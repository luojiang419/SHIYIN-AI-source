import hashlib
import io
import json
from pathlib import Path
import zipfile

import httpx
import pytest

from canvas_core.optional_assets import download_asset
from canvas_core.pose_gallery_cache import GalleryCache


def entry(raw):
    return {'url': 'https://modelscope.cn/api/v1/test', 'size': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}


def clients(handler):
    return lambda: httpx.Client(transport=httpx.MockTransport(handler))


@pytest.mark.parametrize('range_supported', [True, False])
def test_resumes_or_restarts_partial_download_and_reuses_verified_file(tmp_path, range_supported):
    raw = b'whole trusted resource'
    target = tmp_path / 'resource.exe'
    target.with_suffix('.exe.download').write_bytes(raw[:5])
    requests = []
    def handle(request):
        requests.append(request)
        assert request.headers['range'] == 'bytes=5-'
        return httpx.Response(206 if range_supported else 200, content=raw[5:] if range_supported else raw,
                              headers={'Content-Range': f'bytes 5-{len(raw)-1}/{len(raw)}'} if range_supported else {})
    download_asset(entry(raw), target, client_factory=clients(handle))
    assert target.read_bytes() == raw
    download_asset(entry(raw), target, client_factory=clients(lambda _: pytest.fail('重复下载')))
    assert len(requests) == 1
    assert not target.with_suffix('.exe.download').exists()


def test_hash_failure_does_not_replace_preexisting_file_and_retry_repairs(tmp_path):
    target = tmp_path / 'worker.exe'
    target.write_bytes(b'previous')
    raw = b'new trusted'
    with pytest.raises(ValueError, match='SHA-256'):
        download_asset(entry(raw), target, client_factory=clients(lambda _: httpx.Response(200, content=b'x' * len(raw))))
    assert target.read_bytes() == b'previous'
    download_asset(entry(raw), target, client_factory=clients(lambda _: httpx.Response(200, content=raw)))
    assert target.read_bytes() == raw


def snapshot(kind, extra=None):
    row = {'id': kind, '原图': f'img/{kind}/a.webp', '缩略图': f'thumbs/{kind}/a.webp'}
    files = {row['原图']: b'image', row['缩略图']: b'thumb', 'LICENSE': b'non-commercial',
             f'data/{kind}-zh.json': json.dumps([row]).encode()}
    if extra:
        files.update(extra)
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as bundle:
        for name, raw in files.items():
            bundle.writestr(name, raw)
    raw = data.getvalue()
    return raw, {**entry(raw), 'files': len(files), 'unpacked_size': sum(map(len, files.values())), 'entries': 1}


def test_empty_library_installs_from_mirror_then_works_offline_and_automatic_skips(tmp_path):
    raw, package = snapshot('portrait')
    urls = []
    def handle(request):
        urls.append(str(request.url))
        return httpx.Response(200, content=raw)
    manifest = {'packages': {'portrait': package}}
    cache = GalleryCache(tmp_path / 'cache', tmp_path / 'no-baseline', snapshot_manifest=manifest,
                         snapshot_client_factory=clients(handle))
    cache.start('portrait')
    cache.thread.join(5)
    assert cache.status()['status'] == 'succeeded'
    assert cache.status()['progress'] == 100
    assert cache.catalog('portrait')[0]['id'] == 'portrait'
    assert cache.resolve('img/portrait/a.webp').read_bytes() == b'image'
    assert len(urls) == 1
    restored = GalleryCache(cache.root, tmp_path / 'no-baseline')
    assert restored.resolve('thumbs/portrait/a.webp').read_bytes() == b'thumb'
    assert len(restored.catalog('portrait')) == 1
    assert not list((cache.root / 'downloads').glob('*.zip'))


def test_bad_snapshot_path_never_writes_outside_cache(tmp_path):
    raw, package = snapshot('portrait', {'../escaped.txt': b'bad'})
    cache = GalleryCache(tmp_path / 'cache', tmp_path / 'no-baseline', snapshot_manifest={'packages': {'portrait': package}},
                         snapshot_client_factory=clients(lambda _: httpx.Response(200, content=raw)))
    cache.start('portrait')
    cache.thread.join(5)
    assert cache.status()['status'] == 'failed'
    assert not (tmp_path / 'escaped.txt').exists()
    assert cache.catalog('portrait') == []


def test_partial_first_install_keeps_completed_role_and_retry_only_fetches_missing(tmp_path):
    packages, contents = {}, {}
    for kind in ('portrait', 'costume', 'pose'):
        raw, packages[kind] = snapshot(kind)
        packages[kind]['url'] += '/' + kind
        contents[kind] = raw
    requested, fail = [], [True]
    def handle(request):
        kind = request.url.path.split('/')[-1]
        requested.append(kind)
        return httpx.Response(503 if kind == 'costume' and fail[0] else 200, content=contents[kind])
    cache = GalleryCache(tmp_path / 'cache', tmp_path / 'no-baseline', snapshot_manifest={'packages': packages},
                         snapshot_client_factory=clients(handle))
    cache.start()
    cache.thread.join(5)
    assert cache.status()['status'] == 'failed'
    assert len(cache.catalog('portrait')) == 1
    fail[0] = False
    cache.start()
    cache.thread.join(5)
    assert cache.status()['status'] == 'succeeded'
    assert requested.count('portrait') == 1
    assert cache.last_success > 0
    cache.start(automatic=True)
    assert cache.status()['status'] == 'succeeded'


def test_minimal_web_copy_excludes_gallery_and_leaves_source_untouched(tmp_path):
    import runpy
    script = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'tools/stage-optional-assets.py'))
    source, target = tmp_path / 'source', tmp_path / 'target'
    (source / 'assets/pose-gallery/library').mkdir(parents=True)
    (source / 'assets/pose-gallery/library/a.webp').write_bytes(b'large')
    (source / 'assets/pose-gallery/LICENSE').write_text('license')
    (source / 'index.html').write_text('app')
    script['copy_web'](source, target)
    assert not (target / 'assets/pose-gallery/library').exists()
    assert (source / 'assets/pose-gallery/library/a.webp').read_bytes() == b'large'
    assert (target / 'assets/pose-gallery/LICENSE').is_file()
