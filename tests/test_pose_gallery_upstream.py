"""新增来源的离线一致性、边界及 PixAI 不重复计费恢复。"""
import asyncio
import base64
import hashlib
import io
import json
import time

import httpx
from PIL import Image
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from canvas_core import pose_gallery_sources as sources
from canvas_core import pose_gallery_pixai as pixai


def picture():
    output = io.BytesIO()
    Image.new('RGB', (8, 8), 'red').save(output, 'PNG')
    return output.getvalue()


def catalog_fixture(monkeypatch):
    rows = [{'id': 'shisei-C001', '原图': 'img/costumes/shisei/a.png',
             '缩略图': 'thumbs/costumes/shisei/a.webp', 'selectedView': 'front',
             'views': [{'id': 'front', '原图': 'img/costumes/shisei/a.png'},
                       {'id': 'back', '原图': 'img/costumes/shisei/back.png'}]}]
    raw = json.dumps(rows).encode()
    monkeypatch.setitem(sources.SOURCES, 'shisei', ('fixture.json', hashlib.sha256(raw).hexdigest(), 1))
    return raw


def test_fixed_catalog_views_and_original_bytes_survive_offline(tmp_path, monkeypatch):
    raw = catalog_fixture(monkeypatch)
    calls = []
    def respond(request):
        calls.append(str(request.url))
        return httpx.Response(200, content=raw if request.url.path.endswith('.json') else picture())
    cache = sources.CostumeSources(tmp_path, lambda: httpx.Client(transport=httpx.MockTransport(respond)))
    rows = cache.public_catalog('shisei')
    assert rows[0]['views'][1]['原图'].endswith('/shisei/shisei-C001/back/original')
    path = cache.image('shisei', 'shisei-C001', 'back', 'original')
    assert path.read_bytes() == picture()
    assert len(calls) == 2
    restored = sources.CostumeSources(tmp_path, lambda: pytest.fail('离线缓存不应发起网络请求'))
    assert restored.public_catalog('shisei') == rows
    assert restored.image('shisei', 'shisei-C001', 'back', 'original') == path
    with pytest.raises(ValueError):
        restored.image('shisei', 'shisei-C001', '../front', 'original')


def test_bad_catalog_or_html_never_published(tmp_path, monkeypatch):
    catalog_fixture(monkeypatch)
    cache = sources.CostumeSources(tmp_path, lambda: httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b'<html>missing</html>'))))
    with pytest.raises(ValueError, match='校验失败'):
        cache.catalog('shisei')
    assert not (cache.root / 'fixture.json').exists()
    with pytest.raises(ValueError, match='地址无效'):
        cache._fetch('https://localhost/private', 100)


def test_pixai_constraints_and_flash_parameters():
    payload = pixai.task_payload('2050048243034896798', '角色', ['portrait', 'costume', 'pose'])
    assert payload['contextImages'] == ['portrait', 'costume', 'pose']
    assert 'negativePrompt' not in payload and 'mode' not in payload
    with pytest.raises(ValueError):
        pixai.task_payload('unknown', '角色', ['a', 'b', 'c'])
    with pytest.raises(ValueError):
        pixai.task_payload('2024383379556065549', '角色', ['a', 'b'])
    with pytest.raises(ValueError):
        pixai.image_bytes('data:image/png;base64,' + base64.b64encode(b'<html/>').decode())


def test_pixai_create_unknown_is_not_retried(tmp_path, monkeypatch):
    original_client = httpx.AsyncClient
    calls = []
    def respond(request):
        calls.append(request.url.path)
        if request.url.path == '/v1/media/upload':
            return httpx.Response(200, json={'id': str(len(calls))})
        raise httpx.ReadError('lost response')
    monkeypatch.setattr(pixai.httpx, 'AsyncClient', lambda **kw: original_client(transport=httpx.MockTransport(respond), **kw))
    data = 'data:image/png;base64,' + base64.b64encode(picture()).decode()
    ctx = {'provider_env_key_value': lambda _: 'test-secret', 'reference_to_data_url': lambda ref: ref['url']}
    path = tmp_path / 'record.json'
    args = (ctx, {'id': 'pixai'}, '2024383379556065549', '角色', [{'url': data}] * 3, (path, {}))
    for _ in range(2):
        with pytest.raises(pixai.HTTPException, match='409'):
            asyncio.run(pixai.run_generation(*args))
    assert calls.count('/v2/image/create') == 1
    assert 'test-secret' not in path.read_text()


def test_pixai_restored_task_queries_only_and_cdn_has_no_key(tmp_path, monkeypatch):
    original_client = httpx.AsyncClient
    calls = []
    def respond(request):
        calls.append((request.method, str(request.url)))
        if request.url.host == 'cdn.example':
            assert 'authorization' not in request.headers
            return httpx.Response(200, content=picture())
        assert request.headers['Authorization'] == 'Bearer test-secret'
        return httpx.Response(200, json={'status': 'completed', 'outputs': {'mediaUrls': ['https://cdn.example/result.png']}})
    monkeypatch.setattr(pixai.httpx, 'AsyncClient', lambda **kw: original_client(transport=httpx.MockTransport(respond), **kw))
    path = tmp_path / 'record.json'
    path.write_text(json.dumps({'remote_id': '12345', 'submitted_at': time.time(), 'status': 'running'}))
    result, raw = asyncio.run(pixai.run_generation({'provider_env_key_value': lambda _: 'test-secret'}, {'id': 'pixai'},
                                                  '2024383379556065549', '角色', [], (path, {})))
    assert base64.b64decode(result['value']) == picture()
    assert raw['id'] == '12345'
    assert all(method == 'GET' for method, _ in calls)


def test_runtime_discloses_only_service_marker_and_recovery_checks_account(tmp_path):
    from threading import RLock
    from types import SimpleNamespace
    async def original(*args, **kwargs):
        return 'original'
    task_id = 'online_img_' + 'a' * 32
    ctx = {'build_online_image_result': original, 'generate_ai_image': original,
           'runtime_api_provider': lambda _: {'id': 'pixai'}, 'APP_PATHS': SimpleNamespace(data_root=tmp_path),
           'ensure_online_image_task_loaded': lambda _: None, 'current_account_id': lambda: 'member',
           'ONLINE_IMAGE_TASK_LOCK': RLock(), 'ONLINE_IMAGE_TASKS': {task_id: {'_account_id': 'another-member'}}}
    app = FastAPI()
    pixai.register_pixai(app, ctx)
    assert ctx['runtime_api_provider']({'base_url': pixai.ORIGIN, 'api_key': 'secret'}) == {'id': 'pixai', 'image_service': 'pixai'}
    with TestClient(app) as client:
        response = client.post('/api/pose-gallery/pixai-recover', json={'task_id': task_id, 'remote_id': '12345'})
        assert response.status_code == 404
    assert not list(tmp_path.rglob('*.json'))
