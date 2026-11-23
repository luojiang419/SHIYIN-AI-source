import hashlib
import time

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from canvas_core.tutorial_assets import TutorialAssets, register_tutorial_assets


def manager(tmp_path):
    raw = b'validated tutorial media'
    manifest = {'version': 'test-v1', 'files': {'assets/videos/course.mp4': {
        'url': 'https://modelscope.cn/api/v1/test', 'size': len(raw),
        'sha256': hashlib.sha256(raw).hexdigest()}}}
    return TutorialAssets(tmp_path / 'data', tmp_path / 'web', manifest), raw


def wait(manager, name):
    for _ in range(100):
        with manager.lock:
            state = dict(manager.states[name])
        if state['status'] != 'downloading':
            return state
        time.sleep(.01)
    raise AssertionError('download did not finish')


def test_download_persists_and_offline_range_works(tmp_path, monkeypatch):
    assets, raw = manager(tmp_path)
    name = 'assets/videos/course.mp4'
    assert assets.match(r'tutorial\assets\videos\course.mp4') == name
    assert assets.match('tutorial/assets/videos/course.mp4') == name
    calls = []
    def download(entry, target, progress):
        calls.append(target)
        target.parent.mkdir(parents=True)
        target.write_bytes(raw)
        progress(len(raw), len(raw))
    monkeypatch.setattr('canvas_core.tutorial_assets.download_asset', download)
    assets.prepare(name)
    assert wait(assets, name)['status'] == 'ready'
    restarted = TutorialAssets(tmp_path / 'data', tmp_path / 'web', assets.manifest)
    assert restarted.prepare(name)['status'] == 'ready'
    assert len(calls) == 1
    app = FastAPI()
    register_tutorial_assets(app, restarted)
    @app.get('/media')
    def media():
        return restarted.response(name)
    with TestClient(app) as client:
        assert client.get('/api/tutorial-assets/prepare', params={'file': '../secret'}).status_code == 404
        response = client.get('/media', headers={'Range': 'bytes=2-6'})
        assert response.status_code == 206
        assert response.content == raw[2:7]


def test_existing_media_preserved_and_corruption_download_retried(tmp_path, monkeypatch):
    assets, raw = manager(tmp_path)
    name = 'assets/videos/course.mp4'
    old = assets.web / name
    old.parent.mkdir(parents=True)
    old.write_bytes(raw)
    assert assets.prepare(name)['status'] == 'ready'
    old.write_bytes(b'corrupt')
    # 重启后拒绝旧目录内损坏媒体，下载失败可再点击重试。
    assets = TutorialAssets(tmp_path / 'data', tmp_path / 'web', assets.manifest)
    calls = []
    def fail(*args, **kwargs):
        calls.append(1)
        raise OSError('offline')
    monkeypatch.setattr('canvas_core.tutorial_assets.download_asset', fail)
    assets.prepare(name)
    assert wait(assets, name)['status'] == 'error'
    assets.prepare(name)
    assert wait(assets, name)['status'] == 'error'
    assert len(calls) == 2
    assert old.read_bytes() == b'corrupt'
    with pytest.raises(HTTPException):
        assets.response(name)
