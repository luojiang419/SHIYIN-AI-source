"""统一平台组演示：真实画布，独立磁盘存储，不加载正式服务或账号数据。"""
import argparse
from email.parser import BytesParser
from email.policy import default
import hashlib
import importlib.util
import json
import mimetypes
from pathlib import Path
import re
import threading
import time
from http.server import ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

LAB = Path(__file__).resolve().parent
ROOT = LAB.parents[1]
spec = importlib.util.spec_from_file_location('canvas_fixture', ROOT / 'tests/support/canvas_startup_fixture.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


def initial_project(canvas_id):
    if canvas_id.startswith('direct-input-'):
        names = ['fashion-advertising', 'fw-cream-cyan-film', 'levis-adaptive-campaign',
                 'levis-black-white', 'levis-high-key-color', 'standard-advertising',
                 'fashion-advertising', 'levis-high-key-color']
        media = [{'id': f'direct-{i+1}', 'type': 'image', 'x': i % 4 * 208, 'y': i // 4 * 208,
                  'w': 180, 'h': 180, 'preserveOutputThumbnailSize': True,
                  'url': f'/static/img/lookbook-covers/{name}.webp', 'name': f'独立素材 {i+1}'}
                 for i, name in enumerate(names)]
        return {'id': canvas_id, 'title': '独立输入 · 拖动排序演示', 'kind': 'classic', 'project': 'default',
                'updated_at': int(time.time()), 'viewport': {'x': 70, 'y': 160, 'scale': .6},
                'nodes': media + [
                    {'id': 'direct-image', 'type': 'generator', 'x': 970, 'y': 0, 'apiProvider': 'custom', 'model': 'private-image', 'count': 1},
                    {'id': 'direct-video', 'type': 'video', 'x': 1530, 'y': 0, 'apiProvider': 'minimax-h3', 'model': 'MiniMax H3', 'count': 1}],
                'connections': [{'id': f'{node["id"]}-{target}', 'from': node['id'], 'to': target}
                                for node in media for target in ['direct-image', 'direct-video']]}
    names = ['fashion-advertising', 'fw-cream-cyan-film', 'levis-adaptive-campaign',
             'levis-black-white', 'levis-high-key-color', 'standard-advertising']
    return {'id': canvas_id, 'title': '平台组 · 实时顺序演示', 'kind': 'classic', 'project': 'default',
            'updated_at': int(time.time()), 'viewport': {'x': 80, 'y': 180, 'scale': 0.65},
            'nodes': [
                {'id': 'demo-group', 'type': 'output', 'title': '平台组', 'x': 0, 'y': 0, 'w': 820,
                 'images': [{'url': f'/static/img/lookbook-covers/{name}.webp', 'name': f'素材 {i+1}', 'kind': 'image'} for i, name in enumerate(names)]},
                {'id': 'demo-image', 'type': 'generator', 'x': 970, 'y': 0, 'apiProvider': 'custom', 'model': 'private-image', 'count': 1},
                {'id': 'demo-video', 'type': 'video', 'x': 1530, 'y': 0, 'apiProvider': 'minimax-h3', 'model': 'MiniMax H3', 'count': 1},
                {'id': 'demo-loose', 'type': 'image', 'x': 0, 'y': 680, 'w': 240, 'h': 240,
                 'url': '/static/assets/camera-reference/angle-eye-front.png', 'name': '组外图片 · 拖入试试',
                 'preserveOutputThumbnailSize': True}],
            'connections': [{'id': 'group-image', 'from': 'demo-group', 'to': 'demo-image'},
                            {'id': 'group-video', 'from': 'demo-group', 'to': 'demo-video'}]}


def canvas_js():
    source = (ROOT / 'static/js/canvas.js').read_text(encoding='utf-8')
    # 注入点校验：正式画布变化后失败提示，避免静默使用错误补丁。
    anchors = {
        "{id:'output', label:'Output'": "{id:'output', label:'平台组'",
        "function render(){": "function render(){\n    GroupOrderLab.prepare();",
        "    refreshOutputTimer();\n    perfEnd?.();": "    refreshOutputTimer();\n    GroupOrderLab.badges();\n    perfEnd?.();",
        "    const canInput = (node.type==='group'": "    const canInput = node.type === 'group' || (node.type==='group'",
        "    scheduleMinimapNodeUpdate([dragNode.node.id, ...(dragNode.children || []).map(item => item.node.id)]);":
            "    scheduleMinimapNodeUpdate([dragNode.node.id, ...(dragNode.children || []).map(item => item.node.id)]);\n    GroupOrderLab.live();",
        "        if(!draggedGroup) updateGroupMembership(moved);":
            "        if(!draggedGroup) { updateGroupMembership(moved); GroupOrderLab.settle(); }",
        "    dragNode = null;\n    dragBoard = null;":
            "    dragNode = null;\n    GroupOrderLab.badges();\n    dragBoard = null;",
    }
    for old, new in anchors.items():
        if source.count(old) != 1:
            raise RuntimeError(f'演示注入点数量不符：{old[:80]}')
        source = source.replace(old, new)
    return source + '\n' + '\n'.join((LAB / name).read_text(encoding='utf-8')
                                    for name in ['motion.js', 'input-motion.js', 'group-order.js'])


class Handler(fixture.Handler):
    def file(self, path):
        if not path.is_file(): return self.send({}, 404)
        return self.send(path.read_bytes(), mime=mimetypes.guess_type(path.name)[0] or 'application/octet-stream')

    def project(self, canvas_id):
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', canvas_id): raise ValueError('无效演示画布标识')
        path = self.server.data_dir / 'canvases' / f'{canvas_id}.json'
        with self.server.lock:
            if path.is_file(): return json.loads(path.read_text(encoding='utf-8'))
            value = initial_project(canvas_id)
            path.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
            return value

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if path == '/':
            self.send_response(302)
            self.send_header('Location', '/static/canvas.html?id=group-order-demo')
            self.end_headers()
            return
        if path == '/static/js/canvas.js': return self.send(canvas_js().encode(), mime='application/javascript; charset=utf-8')
        if path == '/static/canvas.html':
            html = (ROOT / 'static/canvas.html').read_text(encoding='utf-8')
            revision = hashlib.sha256(canvas_js().encode()).hexdigest()[:12]
            html = html.replace('/static/js/canvas.js?', f'/static/js/canvas.js?group-order-lab={revision}&')
            html = html.replace('</head>', f'<link rel="stylesheet" href="/group-order-lab/demo.css?v={revision}"></head>')
            return self.send(html.encode(), mime='text/html; charset=utf-8')
        if path == '/group-order-lab/demo.css': return self.file(LAB / 'demo.css')
        if path.startswith('/group-media/'): return self.file(self.server.data_dir / 'media' / Path(path).name)
        if path.startswith('/api/canvases/'):
            try: project = self.project(path.split('/')[3])
            except ValueError as exc: return self.send({'detail': str(exc)}, 400)
            if path.endswith('/meta'): return self.send({'id': project['id'], 'updated_at': project['updated_at']})
            return self.send({'canvas': project})
        if path == '/api/group-order-lab/status':
            return self.send({'isolated': True, 'generation_enabled': False, 'data_dir': str(self.server.data_dir)})
        return super().do_GET()

    def do_PUT(self):
        path = urlsplit(self.path).path
        if not path.startswith('/api/canvases/'): return self.send({'detail': '隔离演示不保存账号或应用设置'}, 403)
        try:
            canvas_id = path.split('/')[3]
            project = self.project(canvas_id)
            size = int(self.headers.get('Content-Length', 0))
            if not 0 < size <= 30 * 1024 * 1024: raise ValueError('画布数据过大或为空')
            payload = json.loads(self.rfile.read(size))
            value = {**project, **payload, 'id': canvas_id, 'updated_at': int(time.time()), 'revision': time.time_ns()}
            with self.server.lock:
                target = self.server.data_dir / 'canvases' / f'{canvas_id}.json'
                temporary = target.with_suffix('.tmp')
                temporary.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
                temporary.replace(target)
            return self.send({'canvas': value})
        except (ValueError, OSError) as exc: return self.send({'detail': str(exc)}, 400)

    def do_POST(self):
        path = urlsplit(self.path).path
        size = int(self.headers.get('Content-Length', 0))
        if size > 30 * 1024 * 1024: return self.send({'detail': '演示上传上限30MB'}, 413)
        body = self.rfile.read(size)
        if path == '/api/ai/upload':
            message = BytesParser(policy=default).parsebytes(('Content-Type: ' + self.headers.get('Content-Type', '') + '\r\nMIME-Version: 1.0\r\n\r\n').encode() + body)
            files = []
            for part in message.iter_parts():
                if not part.get_filename(): continue
                content = part.get_payload(decode=True)
                suffix = Path(part.get_filename()).suffix.lower()
                if suffix not in {'.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm', '.mov'}: continue
                name = hashlib.sha256(content).hexdigest() + suffix
                (self.server.data_dir / 'media' / name).write_bytes(content)
                files.append({'url': '/group-media/' + name, 'name': Path(part.get_filename()).name,
                              'kind': 'video' if suffix in {'.mp4', '.webm', '.mov'} else 'image'})
            return self.send({'files': files})
        if path.endswith('/touch'): return self.send({'canvas': {'id': path.split('/')[3], 'updated_at': int(time.time())}})
        if path.endswith('/check'): return self.send({'missing': []})
        return self.send({'detail': '这是排序交互演示，未启用在线生成或正式数据操作'}, 503)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=3027)
    parser.add_argument('--data-dir', type=Path, default=ROOT / 'output/group-order-lab-data')
    args = parser.parse_args()
    canvas_js()  # 启动前验证真实画布注入点。
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.data_dir = args.data_dir.resolve()
    for folder in ['canvases', 'media']: (server.data_dir / folder).mkdir(parents=True, exist_ok=True)
    server.lock = threading.Lock()
    server.config_delay = server.capability_delay = 0
    server.fail_config_once = False
    print(f'平台组隔离演示：http://127.0.0.1:{args.port}/', flush=True)
    server.serve_forever()
