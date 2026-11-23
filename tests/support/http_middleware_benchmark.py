"""测量8MiB流响应的中间件开销；发送端只计数，不缓存整个响应。"""
import asyncio
import json
import statistics
import time
import tracemalloc

from starlette.middleware.base import BaseHTTPMiddleware

import main

PAYLOAD = 8 * 1024 * 1024
CHUNK = b'x' * 65536


async def stream(_scope, _receive, send):
    await send({'type': 'http.response.start', 'status': 200, 'headers': [
        (b'content-type', b'application/octet-stream'), (b'content-length', str(PAYLOAD).encode())]})
    for offset in range(0, PAYLOAD, len(CHUNK)):
        await send({'type': 'http.response.body', 'body': CHUNK, 'more_body': offset + len(CHUNK) < PAYLOAD})


async def once(application):
    complete = asyncio.Event()
    received = False
    total = 0
    async def receive():
        nonlocal received
        if not received:
            received = True
            return {'type': 'http.request', 'body': b'', 'more_body': False}
        await complete.wait()
        return {'type': 'http.disconnect'}
    async def send(message):
        nonlocal total
        if message['type'] == 'http.response.body':
            total += len(message.get('body', b''))
            if not message.get('more_body'):
                complete.set()
    scope = {'type': 'http', 'asgi': {'version': '3.0', 'spec_version': '2.4'}, 'http_version': '1.1',
             'method': 'GET', 'scheme': 'http', 'path': '/api/health', 'raw_path': b'/api/health',
             'query_string': b'', 'root_path': '', 'headers': [(b'host', b'127.0.0.1:8994')],
             'client': ('127.0.0.1', 38000), 'server': ('127.0.0.1', 8994), 'app': main.app}
    await application(scope, receive, send)
    assert total == PAYLOAD, total


async def run():
    async def pass_through(request, call_next):
        return await call_next(request)
    full = stream
    for middleware in reversed(main.app.user_middleware):
        full = middleware.cls(full, *getattr(middleware, 'args', ()), **getattr(middleware, 'kwargs', {}))
    report = {'payload_mib': 8, 'chunk_bytes': len(CHUNK), 'runs': 20, 'results': {}}
    for name, application in [('bare-asgi', stream), ('base-http', BaseHTTPMiddleware(stream, dispatch=pass_through)), ('current-public-stack', full)]:
        await once(application)
        elapsed = []
        for _ in range(20):
            started = time.perf_counter(); await once(application); elapsed.append((time.perf_counter() - started) * 1000)
        tracemalloc.start(); await once(application); _, peak = tracemalloc.get_traced_memory(); tracemalloc.stop()
        report['results'][name] = {'mean_ms': round(statistics.mean(elapsed), 3), 'p95_ms': round(sorted(elapsed)[-2], 3), 'peak_kib': round(peak / 1024, 2)}
    return report


if __name__ == '__main__':
    print(json.dumps(asyncio.run(run()), ensure_ascii=False))
