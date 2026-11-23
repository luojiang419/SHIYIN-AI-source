import asyncio
import gzip
import logging

import pytest
from fastapi import FastAPI
from starlette.responses import Response, StreamingResponse
from fastapi.testclient import TestClient

from canvas_core import runtime


@pytest.mark.parametrize('client,ctype,encoding,compressed', [
    ('192.168.1.4','application/json','gzip',True),
    ('127.0.0.1','application/json','gzip',False),
    ('192.168.1.4','image/png','gzip',False),
    ('192.168.1.4','video/mp4','gzip',False),
    ('192.168.1.4','text/event-stream','gzip',False),
    ('192.168.1.4','text/css','gzip;q=0',False),
])
def test_selective_gzip_keeps_media_sse_and_loopback_unchanged(client, ctype, encoding, compressed):
    app=FastAPI()
    app.add_middleware(runtime.SelectiveGZipMiddleware)
    @app.get('/body')
    def body():
        return Response(b'x'*20000,media_type=ctype,headers={'ETag':'"revision"'})
    with TestClient(app,client=(client,1234)) as request:
        response=request.get('/body',headers={'Accept-Encoding':encoding})
    assert response.content==b'x'*20000
    assert (response.headers.get('content-encoding')=='gzip') is compressed
    assert int(response.headers['content-length']) == (len(gzip.compress(b'x'*20000,compresslevel=5,mtime=0)) if compressed else 20000)


def test_streaming_gzip_and_range_passthrough_have_consistent_headers():
    app=FastAPI();app.add_middleware(runtime.SelectiveGZipMiddleware)
    @app.get('/stream')
    def stream():
        return StreamingResponse(iter([b'x'*10000,b'y'*10000]),media_type='text/plain')
    @app.get('/range')
    def ranged():
        return Response(b'x'*2000,status_code=206,media_type='text/plain',headers={'Content-Range':'bytes 0-1999/4000'})
    with TestClient(app,client=('192.168.1.4',1234)) as client:
        streamed=client.get('/stream');ranged=client.get('/range',headers={'Range':'bytes=0-1999'})
    assert streamed.content==b'x'*10000+b'y'*10000
    assert streamed.headers['content-encoding']=='gzip'
    assert 'content-length' not in streamed.headers
    assert ranged.status_code==206 and 'content-encoding' not in ranged.headers
    assert len(ranged.content)==int(ranged.headers['content-length'])==2000


def test_access_filter_preserves_errors_and_slow_requests():
    filt=runtime.QuietAccessLogFilter()
    def record(status=200, path='/api/health', elapsed=0):
        entry=logging.LogRecord('uvicorn.access',logging.INFO,'',0,'%s %s %s %s %s',('client','GET',path,'1.1',status),None)
        entry.duration_ms=elapsed
        return entry
    assert not filt.filter(record())
    assert filt.filter(record(500)) and filt.filter(record(elapsed=1200))
    assert filt.filter(record(path='/api/works'))


def test_static_websocket_scope_is_closed_without_reading_method():
    from starlette.staticfiles import StaticFiles
    class Files(StaticFiles):
        pass
    runtime.guard_static_file_scopes(Files)
    messages=[]
    async def run():
        async def receive():return {'type':'websocket.connect'}
        async def send(value):messages.append(value)
        await Files(directory='.').__call__({'type':'websocket','path':'/ws','headers':[]},receive,send)
        assert (await Files(directory='.').get_response('ws',{'type':'websocket'})).status_code==404
    asyncio.run(run())
    assert messages==[{'type':'websocket.close','code':1008}]
