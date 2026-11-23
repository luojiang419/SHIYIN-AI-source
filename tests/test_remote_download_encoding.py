import gzip
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import requests
import uvicorn
from fastapi import FastAPI, Request


def test_compressed_upstream_preserves_wire_length_and_streams_valid_response():
    import main
    raw = b'controlled-image-payload-' * 10000
    compressed = gzip.compress(raw)
    class Upstream(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header('Content-Type','image/png')
            self.send_header('Content-Encoding','gzip')
            self.send_header('Content-Length',str(len(compressed)))
            self.end_headers(); self.wfile.write(compressed)
        def log_message(self,*_args):pass
    upstream = ThreadingHTTPServer(('127.0.0.1',0),Upstream)
    threading.Thread(target=upstream.serve_forever,daemon=True).start()
    app=FastAPI()
    @app.get('/proxy')
    def proxy(request: Request):
        return main.download_output(request,f'http://127.0.0.1:{upstream.server_port}/test.png',inline=True)
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=0,log_level='error'))
    worker=threading.Thread(target=server.run,daemon=True);worker.start()
    try:
        deadline=time.monotonic()+5
        while not server.started and worker.is_alive() and time.monotonic()<deadline:time.sleep(.02)
        assert server.started
        port=server.servers[0].sockets[0].getsockname()[1]
        response=requests.get(f'http://127.0.0.1:{port}/proxy',timeout=5)
        assert response.content == raw
        assert response.headers['content-encoding']=='gzip'
        assert int(response.headers['content-length'])==len(compressed)
    finally:
        server.should_exit=True;worker.join(5)
        upstream.shutdown();upstream.server_close()
