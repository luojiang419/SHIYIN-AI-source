"""真实画布菜单演示：只注入菜单布局，演示数据独立持久化。"""
import argparse
import hashlib
import importlib.util
import json
import re
import threading
import time
from email.parser import BytesParser
from email.policy import default
import mimetypes
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

LAB = Path(__file__).resolve().parent
ROOT = LAB.parents[1]
spec = importlib.util.spec_from_file_location('menu_canvas_fixture', ROOT / 'tests/support/canvas_startup_fixture.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


def initial_project(canvas_id):
    return {'id': canvas_id, 'title': '右键菜单 · 用途分类演示', 'kind': 'classic', 'project': 'default',
            'updated_at': int(time.time()), 'viewport': {'x': 70, 'y': 150, 'scale': .68},
            'nodes': [
                {'id': 'menu-image', 'type': 'image', 'x': 0, 'y': 0, 'w': 240, 'h': 280,
                 'url': '/static/img/lookbook-covers/fashion-advertising.webp', 'name': '参考素材'},
                {'id': 'menu-prompt', 'type': 'prompt', 'x': 0, 'y': 410, 'w': 300, 'h': 210,
                 'text': '黄昏的街角，柔和的光线。\n在画布空白处右键，按用途查找节点。'},
                {'id': 'menu-generator', 'type': 'generator', 'x': 500, 'y': 0, 'apiProvider': 'custom',
                 'model': 'private-image', 'count': 1, 'ratio': '4:5'}],
            'connections': [{'id': 'menu-reference-link', 'from': 'menu-image', 'to': 'menu-generator'}]}


class Handler(fixture.Handler):
    def project(self, canvas_id):
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', canvas_id):
            raise ValueError('无效演示画布标识')
        path = self.server.data_dir / f'{canvas_id}.json'
        with self.server.lock:
            if path.is_file():
                return json.loads(path.read_text(encoding='utf-8'))
            value = initial_project(canvas_id)
            path.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
            return value

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if path == '/':
            self.send_response(302)
            self.send_header('Location', '/static/canvas.html?id=menu-demo')
            self.end_headers()
            return
        if path == '/static/canvas.html':
            html = (ROOT / 'static/canvas.html').read_text(encoding='utf-8')
            if self.server.production:
                return self.send(html.encode(), mime='text/html; charset=utf-8')
            revision = hashlib.sha256((LAB / 'menu.js').read_bytes() + (LAB / 'menu.css').read_bytes()).hexdigest()[:12]
            html = html.replace('</head>', f'<link rel="stylesheet" href="/menu-lab/menu.css?v={revision}"></head>')
            html = html.replace('</body>', f'<script defer src="/menu-lab/menu.js?v={revision}"></script></body>')
            return self.send(html.encode(), mime='text/html; charset=utf-8')
        if path == '/static/js/canvas.js':
            return self.send((ROOT / 'static/js/canvas.js').read_bytes(), mime='application/javascript; charset=utf-8')
        if path in {'/menu-lab/menu.js', '/menu-lab/menu.css'}:
            file = LAB / Path(path).name
            mime = 'application/javascript' if file.suffix == '.js' else 'text/css'
            return self.send(file.read_bytes(), mime=mime + '; charset=utf-8')
        if path.startswith('/menu-media/'):
            file = self.server.data_dir / 'media' / Path(path).name
            if not file.is_file():
                return self.send({}, 404)
            return self.send(file.read_bytes(), mime=mimetypes.guess_type(file.name)[0] or 'application/octet-stream')
        if path.startswith('/api/canvases/'):
            try:
                value = self.project(path.split('/')[3])
            except ValueError as error:
                return self.send({'detail': str(error)}, 400)
            if path.endswith('/meta'):
                return self.send({'id': value['id'], 'updated_at': value['updated_at']})
            return self.send({'canvas': value})
        if path == '/api/menu-lab/status':
            return self.send({'isolated': True, 'generation_enabled': False, 'data_dir': str(self.server.data_dir)})
        return super().do_GET()

    def do_POST(self):
        path = urlsplit(self.path).path
        size = int(self.headers.get('Content-Length', 0))
        if not 0 <= size <= 30 * 1024 * 1024:
            return self.send({'detail': '演示上传上限30MB'}, 413)
        body = self.rfile.read(size)
        if path == '/api/ai/upload':
            message = BytesParser(policy=default).parsebytes(('Content-Type: ' + self.headers.get('Content-Type', '') + '\r\nMIME-Version: 1.0\r\n\r\n').encode() + body)
            files = []
            for part in message.iter_parts():
                if not part.get_filename():
                    continue
                content = part.get_payload(decode=True)
                suffix = Path(part.get_filename()).suffix.lower()
                if suffix not in {'.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm', '.mov'}:
                    continue
                name = hashlib.sha256(content).hexdigest() + suffix
                media = self.server.data_dir / 'media'
                media.mkdir(exist_ok=True)
                (media / name).write_bytes(content)
                files.append({'url': '/menu-media/' + name, 'name': Path(part.get_filename()).name,
                              'kind': 'video' if suffix in {'.mp4', '.webm', '.mov'} else 'image'})
            return self.send({'files': files})
        if path.endswith('/touch'):
            value = self.project(path.split('/')[3])
            return self.send({'canvas': {'id': value['id'], 'updated_at': value['updated_at']}})
        if path.endswith('/check'):
            return self.send({'missing': []})
        return self.send({'detail': '菜单演示未启用在线生成'}, 503)

    def do_PUT(self):
        path = urlsplit(self.path).path
        if not path.startswith('/api/canvases/'):
            return self.send({'detail': '演示不修改正式配置'}, 403)
        try:
            canvas_id = path.split('/')[3]
            value = self.project(canvas_id)
            size = int(self.headers.get('Content-Length', 0))
            if not 0 < size <= 30 * 1024 * 1024:
                raise ValueError('画布数据过大或为空')
            payload = json.loads(self.rfile.read(size))
            value = {**value, **payload, 'id': canvas_id, 'updated_at': int(time.time()), 'revision': time.time_ns()}
            with self.server.lock:
                target = self.server.data_dir / f'{canvas_id}.json'
                temporary = target.with_suffix('.tmp')
                temporary.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
                temporary.replace(target)
            return self.send({'canvas': value})
        except (ValueError, OSError) as error:
            return self.send({'detail': str(error)}, 400)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=3033)
    parser.add_argument('--data-dir', type=Path, default=ROOT / '本地资料/产出/验证输出/canvas-menu-lab-data')
    parser.add_argument('--production', action='store_true', help='仅加载正式画布资源，不注入演示工具条')
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.data_dir = args.data_dir.resolve()
    server.production = args.production
    server.data_dir.mkdir(parents=True, exist_ok=True)
    server.lock = threading.Lock()
    server.config_delay = server.capability_delay = 0
    server.fail_config_once = False
    print(f'真实画布菜单演示：http://127.0.0.1:{args.port}/', flush=True)
    server.serve_forever()
