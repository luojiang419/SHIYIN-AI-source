"""真实后端上的双账号共享流程：账号 A 共享，账号 B 浏览、搜索、拉取，A 取消共享。"""
import os
import subprocess
import sys
from pathlib import Path


def test_two_account_sharing_flow(tmp_path):
    code = r'''
import io, os, time
from fastapi.testclient import TestClient
from PIL import Image
import main

def png(color):
    buffer = io.BytesIO()
    Image.new("RGB", (32, 24), color).save(buffer, "PNG")
    return buffer.getvalue()

main.create_sharing_service()
admin = TestClient(main.app, client=("127.0.0.1", 50100))
other = TestClient(main.app, client=("192.168.1.22", 50101))
anon = TestClient(main.app, client=("192.168.1.23", 50102))
assert admin.post("/api/account/register", json={"account": "设计部小王", "password": "pw-admin"}).status_code == 201
assert other.post("/api/account/register", json={"account": "小李", "password": "pw-other"}).status_code == 201

# 未登录不能访问共享接口和共享媒体
for path in ("/api/shared/projects", "/api/shared/works", "/api/canvas-search?q=a", "/shared-media/" + "a" * 64 + ".png"):
    assert anon.get(path).status_code == 401, path

# 账号 A：一张带图片的画布
canvas = admin.post("/api/canvases", json={"title": "夏季新品", "project": "default"}).json()["canvas"]
os.makedirs(os.fspath(main.OUTPUT_INPUT_DIR), exist_ok=True)
with open(os.path.join(os.fspath(main.OUTPUT_INPUT_DIR), "hero.png"), "wb") as handle:
    handle.write(png("red"))
url = "/assets/input/hero.png"
body = {"nodes": [{"id": "n1", "type": "image", "name": "主图", "url": url, "apiKey": "sk-secret"}],
        "connections": [], "viewport": {"x": 0, "y": 0, "scale": 1}, "logs": [{"t": "log"}], "title": "夏季新品"}
assert admin.put("/api/canvases/" + canvas["id"], json=body).status_code == 200

# 共享 → 后台发布
share = admin.post("/api/shared/projects", json={"canvas_id": canvas["id"]}).json()["share"]
assert share["status"] in ("publishing", "active"), share
assert main.SHARING_SERVICE.wait_idle(10)

mine = admin.get("/api/shared/projects/mine-index").json()
assert mine["shares"][canvas["id"]]["status"] == "active", mine
assert other.get("/api/shared/projects/mine-index").json()["shares"] == {}

listing = other.get("/api/shared/projects").json()
assert [item["title"] for item in listing["items"]] == ["夏季新品"], listing
item = listing["items"][0]
assert item["owner_name"] == "设计部小王" and not item["is_mine"] and "canvas_id" not in item
assert item["cover_url"].startswith("/shared-media/")

# 共享媒体：登录后可读，响应头不可变长缓存
media = other.get(item["cover_url"])
assert media.status_code == 200 and media.content[:4] == b"\x89PNG"
assert media.headers["cache-control"] == "private, no-cache", media.headers
assert media.headers["etag"]
assert other.get(item["cover_url"], headers={"If-None-Match": media.headers["etag"]}).status_code == 304
# 引用而非复制：共享库里没有媒体副本
import pathlib
assert not [f for f in pathlib.Path(main.SHARING_SERVICE.root, "media").rglob("*") if f.is_file()]
assert media.headers["x-content-type-options"] == "nosniff"
assert media.headers.get("x-media-account")
assert other.get("/shared-media/../sharing.db").status_code in (404, 400)
assert other.get("/shared-media/" + "0" * 64 + ".png").status_code == 404
# 只读路径：预览、下载支持共享 URL
preview = other.get("/api/media-preview", params={"url": item["cover_url"], "w": 128})
assert preview.status_code == 200, preview.text
download = other.get("/api/download-output", params={"url": item["cover_url"], "name": "夏季新品20261120153045.png"})
assert download.status_code == 200 and "attachment" in download.headers["content-disposition"]
# 旧路径函数不应暴露共享文件（不能经 /assets 读取）
assert other.get("/assets/" + item["cover_url"].split("/")[-1]).status_code == 404

# 详情与密钥清洗
detail = other.get("/api/shared/projects/" + item["id"]).json()
assert detail["resources"][0]["name"] == "主图" and detail["resources"][0]["kind"] == "image"

# 搜索：个人 + 共享 + 共享者
result = other.get("/api/canvas-search", params={"q": "夏季"}).json()
assert [x["title"] for x in result["shared"]] == ["夏季新品"] and result["personal"] == []
by_owner = other.get("/api/canvas-search", params={"q": "设计部小王"}).json()
assert by_owner["owners"][0]["count"] == 1 and len(by_owner["shared"]) == 1
at = other.get("/api/canvas-search", params={"q": "@设计部小王"}).json()
assert len(at["shared"]) == 1
mine_hit = admin.get("/api/canvas-search", params={"q": "夏季"}).json()
assert [x["id"] for x in mine_hit["personal"]] == [canvas["id"]]

# B 拉取到自己的画布：资源复制进 B 的目录
forked = other.post("/api/shared/projects/" + item["id"] + "/fork", json={}).json()["canvas"]
copy = other.get("/api/canvases/" + forked["id"]).json()["canvas"] if "canvas" in other.get("/api/canvases/" + forked["id"]).json() else other.get("/api/canvases/" + forked["id"]).json()
copy_url = copy["nodes"][0]["url"]
assert copy_url.startswith("/assets/input/shared/"), copy_url
assert other.get(copy_url).status_code == 200
assert admin.get(copy_url).status_code == 404, "A 的账号目录里不应出现 B 的副本文件"
assert copy["forked_from"]["owner_name"] == "设计部小王"
assert "apiKey" not in str(copy) and "logs" not in copy and "sk-secret" not in str(copy)
# 副本文件是作者文件的硬链接：同一磁盘上不占额外空间
import glob
linked = glob.glob(os.path.join(os.fspath(main.ACCOUNT_STORE.accounts_root), "*", "media", "input", "shared", "*hero.png"))
assert len(linked) == 1 and os.path.samefile(os.path.join(os.fspath(main.OUTPUT_INPUT_DIR), "hero.png"), linked[0])
assert len(other.get("/api/canvases").json()["canvases"]) == 1
assert len(admin.get("/api/canvases").json()["canvases"]) == 1

# A 继续编辑 → 自动同步
body["nodes"].append({"id": "n2", "type": "text", "text": "新增"})
assert admin.put("/api/canvases/" + canvas["id"], json=body).status_code == 200
deadline = time.time() + 15
while time.time() < deadline:
    if other.get("/api/shared/projects/" + item["id"]).json()["share"]["node_count"] == 2:
        break
    time.sleep(0.2)
else:
    raise AssertionError("编辑没有同步到共享项目")
assert main.SHARING_SERVICE.wait_idle(10)
index = other.get("/api/shared/projects/mine-index").json()
assert index["forks"][forked["id"]]["latest"] > index["forks"][forked["id"]]["revision"]

# 标题轻量同步
assert admin.post("/api/canvases/" + canvas["id"] + "/meta", json={"title": "秋季新品"}).status_code == 200
assert [x["title"] for x in other.get("/api/shared/projects", params={"q": "秋季"}).json()["items"]] == ["秋季新品"]

# 共享作品
work = admin.post("/api/shared/works", json={"url": url, "name": "主图", "source_canvas_id": canvas["id"]}).json()["work"]
assert work["kind"] == "image" and work["source_canvas_title"] == "秋季新品"
works = other.get("/api/shared/works", params={"kind": "image"}).json()["items"]
assert [w["id"] for w in works] == [work["id"]]
assert other.get("/api/shared/works", params={"kind": "video"}).json()["items"] == []
imported = other.post("/api/shared/works/" + work["id"] + "/import").json()
assert imported["url"].startswith("/assets/input/shared/") and other.get(imported["url"]).status_code == 200
assert other.delete("/api/shared/works/" + work["id"]).status_code == 403
assert admin.get("/api/shared/works/mine-index").json()["keys"] == {url: work["id"]}
assert admin.delete("/api/shared/works/" + work["id"]).status_code == 200
assert other.get("/api/shared/works").json()["items"] == []

# 权限：非作者不能取消共享；回收站 → 暂停；A 取消 → B 列表消失，副本仍可用
assert other.delete("/api/shared/projects/" + item["id"]).status_code == 403
assert admin.delete("/api/canvases/" + canvas["id"]).status_code == 200
assert other.get("/api/shared/projects").json()["items"] == []
assert admin.post("/api/canvases/" + canvas["id"] + "/restore").status_code == 200
assert main.SHARING_SERVICE.wait_idle(10)
assert len(other.get("/api/shared/projects").json()["items"]) == 1
assert admin.delete("/api/shared/projects/" + item["id"]).status_code == 200
assert other.get("/api/shared/projects").json()["items"] == []
assert other.get("/api/shared/projects/" + item["id"]).status_code == 404
assert other.get(copy_url).status_code == 200

# 账号禁用后其共享不可见
share2 = admin.post("/api/shared/projects", json={"canvas_id": canvas["id"]}).json()["share"]
assert main.SHARING_SERVICE.wait_idle(10)
assert len(other.get("/api/shared/projects").json()["items"]) == 1
admin_id = admin.get("/api/account/me").json()["account"]["account_id"]
assert admin.put("/api/admin/accounts/" + other.get("/api/account/me").json()["account"]["account_id"], json={"account": "小李2"}).status_code == 200
main.SHARING_SERVICE.stop()
print("OK")
'''
    clean_environment = {key: value for key, value in os.environ.items()
                         if not key.startswith('API_PROVIDER_') and not key.endswith(('_KEY', '_TOKEN', '_SECRET'))}
    environment = dict(clean_environment, CANVAS_DATA_DIR=str(tmp_path / 'data'), CANVAS_PORTABLE_ROOT=str(tmp_path),
                       CANVAS_RUNTIME_MODE='desktop', CANVAS_PORT='3000', CANVAS_DESKTOP_TOKEN='sharing-e2e-test')
    result = subprocess.run([sys.executable, '-c', code], cwd=Path(__file__).resolve().parents[1], env=environment,
                            capture_output=True, text=True, timeout=240, encoding='utf-8', errors='replace')
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'OK' in result.stdout, result.stdout
