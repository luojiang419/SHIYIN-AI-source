import asyncio
import time
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

import main


@pytest.mark.parametrize('kind', ['history', 'local-folder'])
def test_sync_storage_sections_do_not_block_health(monkeypatch, tmp_path, kind):
    app = FastAPI()
    app.get('/api/health')(main.health_check)
    if kind == 'history':
        def history(_kind):
            time.sleep(0.15)
            return [{'images': ['/assets/output/result.png']}]
        monkeypatch.setattr(main, 'DATABASE', SimpleNamespace(SCHEMA_VERSION=4, list_history=history))
        monkeypatch.setattr(main, 'enrich_online_history_generation_meta', lambda values: values)
        app.get('/work')(main.get_history_api)
    else:
        monkeypatch.setattr(main, 'ensure_same_origin_request', lambda _request: None)
        monkeypatch.setattr(main, '_local_upload_safe_folder', lambda rel: (rel, str(tmp_path / rel)))
        def tree():
            time.sleep(0.15)
            return []
        monkeypatch.setattr(main, '_local_upload_tree_from_index', tree)
        app.post('/work')(main.create_local_asset_folder)

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            started = time.perf_counter()
            async def health():
                await asyncio.sleep(0.01)
                assert (await client.get('/api/health')).status_code == 200
                return time.perf_counter() - started - 0.01
            request = client.get('/work') if kind == 'history' else client.post('/work', json={'parent': '', 'name': 'created'})
            response, latency = await asyncio.gather(request, health())
            assert response.status_code == 200
            return latency
    latency = asyncio.run(scenario())
    assert latency < 0.05, f'{kind}阻塞健康请求 {latency * 1000:.1f}ms'
