import hashlib
import json
from pathlib import Path

import httpx
import pytest

from canvas_core.optional_assets import download_asset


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
    assert not (target / 'assets/pose-gallery').exists()
