"""任务331第二批：带内容版本的预览长缓存，/assets 与 /output 条件请求返回 304。"""
import asyncio
import os
from email.utils import formatdate
from unittest.mock import patch

import httpx
from PIL import Image

import main
from canvas_core.account_storage import AccountStorageRegistry, ScopedDatabaseProxy, ScopedDataLayoutProxy, ScopedPath
from canvas_core.accounts import AccountStore
from canvas_core.data_layout import DataLayout
from canvas_core.database import CanvasDatabase


def fixture(tmp_path):
    layout = DataLayout.from_root(tmp_path)
    layout.ensure()
    db = CanvasDatabase(layout.database_file)
    db.initialize()
    store = AccountStore(tmp_path)
    store.initialize()
    registry = AccountStorageRegistry(store, layout, db)
    identity = store.register("缓存头管理员", "pw")
    media = registry.layout_for(identity.account_id).media_generated / "photo.png"
    Image.new("RGB", (80, 60), "red").save(media)
    exported = registry.layout_for(identity.account_id).exports / "report.png"
    exported.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (8, 8), "blue").save(exported)
    patches = patch.multiple(
        main, ACCOUNT_STORE=store, ACCOUNT_STORAGE=registry,
        DATABASE=ScopedDatabaseProxy(registry), DATA_LAYOUT=ScopedDataLayoutProxy(registry),
        OUTPUT_OUTPUT_DIR=ScopedPath(lambda item: item.media_generated, registry),
        MEDIA_PREVIEW_DIR=ScopedPath(lambda item: item.cache_previews, registry),
    )
    return store, identity, media, exported, patches


def run_client(tmp_path, scenario):
    store, identity, media, exported, patches = fixture(tmp_path)

    async def run():
        with patches:
            transport = httpx.ASGITransport(app=main.app, client=("127.0.0.1", 50132))
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
                client.cookies.set(main.ACCOUNT_SESSION_COOKIE, store.create_session(identity))
                await scenario(client, media, exported)

    asyncio.run(run())


def content_revision(path):
    stat = os.stat(path)
    return f"{stat.st_mtime_ns:x}-{stat.st_size:x}"


def test_preview_with_content_revision_is_immutable_and_revalidates(tmp_path):
    async def scenario(client, media, _exported):
        params = {"url": "/assets/output/photo.png", "w": 64, "rev": content_revision(media)}
        first = await client.get("/api/media-preview", params=params)
        assert first.status_code == 200
        assert first.headers["cache-control"] == main.MEDIA_PREVIEW_IMMUTABLE_CACHE_CONTROL
        assert first.headers["etag"]
        assert "Cookie" in first.headers["vary"]
        assert first.headers["x-media-account"]
        repeat = await client.get("/api/media-preview", params=params, headers={"If-None-Match": first.headers["etag"]})
        assert repeat.status_code == 304
        assert repeat.headers["cache-control"] == main.MEDIA_PREVIEW_IMMUTABLE_CACHE_CONTROL
        assert repeat.headers["etag"] == first.headers["etag"]

    run_client(tmp_path, scenario)


def test_preview_without_matching_revision_keeps_no_cache(tmp_path):
    async def scenario(client, media, _exported):
        # 画布用 URL 哈希作 rev，文件原地覆盖后 rev 不变，不能声明长缓存。
        for params in (
            {"url": "/assets/output/photo.png", "w": 64},
            {"url": "/assets/output/photo.png", "w": 64, "rev": "1x2y3z"},
            {"url": "/assets/output/photo.png", "w": 64, "rev": "0-0"},
        ):
            response = await client.get("/api/media-preview", params=params)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "private, no-cache"
            assert response.headers["etag"]
        stale = content_revision(media)
        Image.new("RGB", (80, 60), "green").save(media)
        os.utime(media, ns=(os.stat(media).st_atime_ns, os.stat(media).st_mtime_ns + 5_000_000_000))
        response = await client.get("/api/media-preview", params={"url": "/assets/output/photo.png", "w": 64, "rev": stale})
        assert response.headers["cache-control"] == "private, no-cache"

    run_client(tmp_path, scenario)


def test_assets_and_output_answer_conditional_requests_with_304(tmp_path):
    async def scenario(client, media, exported):
        for url in ("/assets/output/photo.png", "/assets/generated/photo.png", "/output/report.png"):
            first = await client.get(url)
            assert first.status_code == 200, url
            assert first.headers["cache-control"] == "private, no-cache"
            etag, last_modified = first.headers["etag"], first.headers["last-modified"]
            for headers in (
                {"If-None-Match": etag},
                {"If-None-Match": f'W/{etag}'},
                {"If-None-Match": f'"other", {etag}'},
                {"If-Modified-Since": last_modified},
            ):
                cached = await client.get(url, headers=headers)
                assert cached.status_code == 304, (url, headers)
                assert cached.content == b""
                assert cached.headers["etag"] == etag
                assert cached.headers["cache-control"] == "private, no-cache"
                assert "Cookie" in cached.headers["vary"]
            assert (await client.get(url, headers={"If-None-Match": '"other"'})).status_code == 200
            # If-None-Match 存在时忽略 If-Modified-Since（RFC 9110）。
            assert (await client.get(url, headers={"If-None-Match": '"other"', "If-Modified-Since": last_modified})).status_code == 200
            older = formatdate(os.stat(media).st_mtime - 3600, usegmt=True)
            assert (await client.get(url, headers={"If-Modified-Since": older})).status_code == 200
        # 同一 URL 文件被覆盖后 ETag 变化，旧验证器拿到 200 全量。
        first = await client.get("/assets/output/photo.png")
        Image.new("RGB", (80, 60), "green").save(media)
        os.utime(media, ns=(os.stat(media).st_atime_ns, os.stat(media).st_mtime_ns + 5_000_000_000))
        changed = await client.get("/assets/output/photo.png", headers={"If-None-Match": first.headers["etag"]})
        assert changed.status_code == 200
        assert changed.headers["etag"] != first.headers["etag"]

    run_client(tmp_path, scenario)


def test_conditional_headers_do_not_leak_into_unrelated_routes():
    assert main.MEDIA_CONDITIONAL_REQUEST.get() == ("", "")


def test_http_not_modified_rules():
    assert main.http_not_modified('"a"', "", '"a"')
    assert main.http_not_modified('"a"', "", 'W/"a"')
    assert main.http_not_modified('W/"a"', "", '"b", "a"')
    assert main.http_not_modified('"a"', "", "*")
    assert not main.http_not_modified('"a"', "", '"b"')
    assert not main.http_not_modified("", "", '"a"')
    stamp = "Wed, 18 Nov 2026 10:00:00 GMT"
    assert main.http_not_modified('"a"', stamp, "", stamp)
    assert main.http_not_modified('"a"', stamp, "", "Wed, 18 Nov 2026 11:00:00 GMT")
    assert not main.http_not_modified('"a"', stamp, "", "Wed, 18 Nov 2026 09:00:00 GMT")
    assert not main.http_not_modified('"a"', stamp, "", "not a date")
    assert not main.http_not_modified('"a"', stamp)
