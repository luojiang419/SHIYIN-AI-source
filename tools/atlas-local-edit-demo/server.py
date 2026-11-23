"""仅本机的 Atlas 局部编辑演示；不读取账号或访问生成服务。"""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse
import re

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOURCE = ROOT / 'app/web/atlas/index.html'
SAMPLE = ROOT / 'atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(HERE), **kwargs)

    def do_GET(self):
        route = self.path.split('?', 1)[0]
        if route in ('/original.jpg', '/reference.jpg'):
            self.send_bytes(SAMPLE.read_bytes(), 'image/jpeg')
        elif route == '/baseline':
            source = SOURCE.read_text(encoding='utf-8')
            source = re.sub(r'<script src="(?:history|queue|ai)\.js[^\"]*"></script>', '', source)
            self.send_bytes(source.encode('utf-8'), 'text/html; charset=utf-8')
        elif route == '/favicon.ico':
            self.send_response(204)
            self.end_headers()
        else:
            super().do_GET()

    def send_bytes(self, content, content_type):
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(content)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8943)
    args = parser.parse_args()
    print(f'Atlas 局部编辑演示：http://127.0.0.1:{args.port}/', flush=True)
    ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()
