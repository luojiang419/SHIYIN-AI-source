import asyncio
import copy
import time

import httpx
from fastapi import FastAPI

import main
from canvas_core.database import CanvasDatabase


def routed_app():
    # 使用正式处理函数，隔离鉴权和启动维护，专门验证事件循环与并发保存。
    app = FastAPI()
    app.put('/api/canvases/{canvas_id}')(main.update_canvas)
    app.get('/api/health')(main.health_check)
    return app


def test_large_save_does_not_block_health(monkeypatch):
    stored = {'id': 'large', 'revision': 1, 'updated_at': 1, 'nodes': [], 'connections': []}

    def read(_identifier):
        time.sleep(0.12)
        return copy.deepcopy(stored)

    def write(canvas, *_args, **_kwargs):
        time.sleep(0.12)
        canvas['revision'] = 2

    monkeypatch.setattr(main, 'load_canvas', read)
    monkeypatch.setattr(main, 'save_canvas', write)
    payload = {'base_revision': 1, 'nodes': [{'id': str(i), 'text': 'x' * 9000} for i in range(100)],
               'logs': [{'message': 'y' * 3600} for _ in range(500)]}

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=routed_app()), base_url='http://test') as client:
            started = time.perf_counter()

            async def healthy():
                await asyncio.sleep(0.01)
                response = await client.get('/api/health')
                assert response.status_code == 200
                return time.perf_counter() - started - 0.01

            save, latency = await asyncio.gather(client.put('/api/canvases/large', json=payload), healthy())
            assert save.status_code == 200
            return latency

    latency = asyncio.run(scenario())
    assert latency < 0.05, f'2.7MB保存期间健康请求延迟 {latency * 1000:.1f}ms'


def test_parallel_revision_checks_are_atomic(monkeypatch, tmp_path):
    database = CanvasDatabase(tmp_path / 'canvas.db')
    database.initialize()
    initial = database.save_canvas({'id': 'same', 'title': 'initial', 'nodes': [], 'connections': []})
    monkeypatch.setattr(main, 'DATABASE', database)
    monkeypatch.setattr(main, 'publish_entity_changed', lambda *_args, **_kwargs: None)

    def read(identifier):
        value = database.get_canvas(identifier)
        time.sleep(0.02)  # 放大读取revision后、写入前的竞争窗口。
        return value

    monkeypatch.setattr(main, 'load_canvas', read)

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=routed_app()), base_url='http://test') as client:
            return await asyncio.gather(*(client.put('/api/canvases/same', json={
                'base_revision': initial['revision'], 'title': f'edit-{i}', 'nodes': [],
            }) for i in range(8)))

    responses = asyncio.run(scenario())
    assert sorted(response.status_code for response in responses) == [200] + [409] * 7
    assert database.get_canvas('same')['revision'] == initial['revision'] + 1
