"""仅本机的批量换装操作演示；通过运行中安装版使用现有账号/API。"""
import argparse
import copy
import hashlib
import io
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import threading
import time
import uuid
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urljoin, urlsplit

from PIL import Image, ImageOps
import requests

from planner import LABELS, ROLES, build

LAB = Path(__file__).resolve().parent
ROOT = LAB.parents[2]


class Lab:
    def __init__(self, data, upstream, sample_dir):
        self.data = data
        self.data.mkdir(parents=True, exist_ok=True)
        for folder in ['assets', 'runs']:
            (self.data / folder).mkdir(exist_ok=True)
        self.lock = threading.RLock()
        self.http_lock = threading.Lock()
        self.session = requests.Session()
        self.base = upstream.rstrip('/')
        self.ready = False
        self.reason = '安装版未连接；可上传、连接、预览与模拟执行'
        self.models = []
        self.assets = self.read('assets.json', {})
        self.seed(sample_dir)
        token = os.environ.pop('OUTFIT_DEMO_DESKTOP_TOKEN', '')
        if token:
            try:
                self.request('GET', '/api/auth/bootstrap', params={'token': token}, allow_redirects=False)
                providers = self.request('GET', '/api/providers').json()['providers']
                provider = next(p for p in providers if p['id'] == 'shiying')
                self.models = list(provider.get('image_models') or [])
                self.ready = bool(provider.get('image_generation_ready') and provider.get('has_key'))
                self.reason = '' if self.ready else '安装版的 shiying 图片配置暂不可用'
            except Exception:
                self.reason = '安装版连接失败；请确认桌面软件已登录，然后重启本演示'
        self.state = self.read('state.json', self.initial_state())
        self.write('state.json', self.state)
        # 未结束的真实任务只续查原ID，绝不自动补发提交。
        for path in (self.data / 'runs').glob('*.json'):
            run = json.loads(path.read_text('utf-8'))
            if run['status'] == 'running':
                if run['mode'] == 'live' and self.ready:
                    threading.Thread(target=self.work, args=(run['id'], True), daemon=True).start()
                else:
                    run['status'] = 'interrupted'
                    self.write_run(run)

    def read(self, name, default):
        path = self.data / name
        # Windows 读句柄与原子替换不能并发；和 write 共用锁。
        with self.lock:
            return json.loads(path.read_text('utf-8')) if path.exists() else default

    def write(self, name, value):
        path = self.data / name
        with self.lock:
            temporary = path.with_suffix('.tmp')
            temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
            temporary.replace(path)

    def request(self, method, path, **kwargs):
        with self.http_lock:
            response = self.session.request(method, urljoin(self.base + '/', path), timeout=kwargs.pop('timeout', 30), **kwargs)
        response.raise_for_status()
        return response

    def theme(self):
        try:
            mode = self.request('GET', '/api/preferences', timeout=5).json().get('values', {}).get('theme', 'system')
            if mode in {'light', 'dark', 'pure-white', 'system'}:
                return {'mode': mode, 'source': 'installed'}
        except (requests.RequestException, ValueError):
            pass
        return {'mode': 'system', 'source': 'system'}

    def asset(self, role, name, content, source='upload'):
        image = Image.open(io.BytesIO(content))
        image.load()
        image = ImageOps.exif_transpose(image)
        image.thumbnail((2400, 2400))
        image = image.convert('RGB')
        key = uuid.uuid4().hex
        filename = key + '.jpg'
        image.save(self.data / 'assets' / filename, quality=95)
        item = {'id': key, 'role': role, 'name': name[:100], 'url': '/assets/' + filename,
                'width': image.width, 'height': image.height, 'file': filename, 'source': source}
        with self.lock:
            self.assets[key] = item
            self.write('assets.json', self.assets)
        return {k: v for k, v in item.items() if k not in {'file', 'upstream'}}

    def seed(self, folder):
        if self.assets or not folder:
            return
        for role, name in [('target', '摄影棚人物'), ('pose', '举臂屈膝动作'),
                           ('top', '米色衬衫与白色内搭'), ('bottom', '米色抽绳短裤')]:
            path = folder / 'inputs' / (role + '.jpg')
            if path.is_file():
                self.asset(role, name, path.read_bytes(), 'sample')
        for role, name, filename in [('top', '白色系带上衣（小图）', 'top.png'),
                                      ('bottom', '牛仔短裙（小图）', 'skirt.png'),
                                      ('shoes', '白色长靴（小图）', 'boots.png')]:
            path = LAB.parent / 'assets' / filename
            if path.is_file():
                self.asset(role, name, path.read_bytes(), 'sample')
        target = folder / 'inputs' / 'target.jpg'
        if target.is_file():
            image = Image.open(target).convert('RGB')
            image = image.crop((120, 80, 750, 650))
            stream = io.BytesIO()
            image.save(stream, 'JPEG', quality=95)
            self.asset('background', '蓝色棚墙背景区域', stream.getvalue(), 'sample-crop')
        if (folder / 'result.png').is_file():
            # 保留真实原图字节；此条与当前运行结果分开显示。
            shutil.copyfile(folder / 'result.png', self.data / 'assets' / 'previous-real.png')

    def initial_state(self):
        groups = {}
        for role, _ in ROLES:
            items = [key for key, asset in self.assets.items() if asset['role'] == role]
            active = role in {'target', 'pose', 'top', 'bottom'} and bool(items)
            groups[role] = {'items': items, 'selected': items[:1] if active else [], 'connected': active}
        return {'mode': 'grid', 'groups': groups, 'settings': {'model': 'gemini-3-pro-image-preview',
                'size': '1536x2048', 'quality': 'high', 'instruction': ''}}

    def write_run(self, run):
        self.write('runs/' + run['id'] + '.json', run)

    def get_run(self, key):
        if not re.fullmatch('[0-9a-f]{32}', key):
            raise ValueError('无效运行标识')
        return self.read('runs/' + key + '.json', None)

    def create_run(self, payload):
        mode = payload.get('mode')
        if mode not in {'simulation', 'live'}:
            raise ValueError('请选择模拟或真实生成')
        if mode == 'live' and not self.ready:
            raise ValueError(self.reason)
        state = payload.get('state') or {}
        plan = build(state, self.assets)
        if not plan['valid']:
            raise ValueError('；'.join(plan['errors']))
        keys = payload.get('taskKeys') or [t['key'] for t in plan['tasks']]
        if not isinstance(keys, list) or len(keys) != len(set(keys)):
            raise ValueError('重复任务项')
        tasks = [copy.deepcopy(t) for t in plan['tasks'] if t['key'] in keys]
        if not tasks or len(tasks) != len(keys):
            raise ValueError('所选任务已变化，请重新查看计划')
        settings = state.get('settings') or {}
        model = settings.get('model')
        if mode == 'live' and model not in self.models:
            raise ValueError('所选模型不在安装版 shiying 配置中')
        if settings.get('size') not in {'1024x1024', '1536x2048', '2048x1536', '1152x2048'}:
            raise ValueError('无效输出尺寸')
        if settings.get('quality') not in {'auto', 'high'}:
            raise ValueError('无效质量参数')
        key = str(payload.get('requestId') or '').replace('-', '')
        if not re.fullmatch('[0-9a-f]{32}', key):
            raise ValueError('无效请求标识')
        fingerprint = hashlib.sha256(json.dumps([state, mode, keys], sort_keys=True).encode()).hexdigest()
        with self.lock:
            existing = self.get_run(key)
            if existing:
                if existing['fingerprint'] != fingerprint:
                    raise ValueError('请求标识已使用，参数不一致')
                return existing
            for task in tasks:
                task.update(status='queued', error='', submitted=False,
                            taskId='canvas_img_' + hashlib.md5((key + task['key']).encode()).hexdigest())
            run = {'id': key, 'fingerprint': fingerprint, 'mode': mode, 'status': 'running',
                   'createdAt': time.time(), 'settings': copy.deepcopy(settings), 'tasks': tasks}
            self.write_run(run)
        threading.Thread(target=self.work, args=(key,), daemon=True).start()
        return run

    def upload_upstream(self, ref):
        with self.lock:
            asset = self.assets[ref['id']]
            cached = asset.get('upstream')
        if cached:
            return {'url': cached, 'name': ref['name'], 'kind': 'image'}
        with (self.data / 'assets' / asset['file']).open('rb') as handle:
            response = self.request('POST', '/api/ai/upload', files={'files': (asset['file'], handle, 'image/jpeg')}, timeout=60)
        url = response.json()['files'][0]['url']
        with self.lock:
            asset['upstream'] = url
            self.write('assets.json', self.assets)
        return {'url': url, 'name': ref['name'], 'kind': 'image'}

    def work(self, key, resume=False):
        run = self.get_run(key)
        for task in run['tasks']:
            if task['status'] in {'succeeded', 'simulated', 'failed', 'unknown'}:
                continue
            try:
                task['status'] = 'running'
                self.write_run(run)
                if run['mode'] == 'simulation':
                    time.sleep(.4)
                    task['status'] = 'simulated'
                    self.write_run(run)
                    continue
                if not task['submitted'] and not resume:
                    refs = [self.upload_upstream(ref) for ref in task['refs']]
                    payload = {'provider_id': 'shiying', 'model': run['settings']['model'],
                               'size': run['settings']['size'], 'quality': run['settings']['quality'],
                               'n': 1, 'auto_optimize_prompt': False, 'prompt': task['prompt'],
                               'reference_images': refs, 'prompt_context': {'batch_mode': 'shared-outfit',
                                'batch_outfit_request_id': task['taskId'].removeprefix('canvas_img_')}}
                    task['request'] = payload
                    task['submitted'] = True
                    self.write_run(run)  # 网络请求前落盘，响应丢失也只能查询。
                    try:
                        result = self.request('POST', '/api/canvas-image-tasks', json=payload, timeout=45).json()
                        if result.get('provider_id') != 'shiying' or result.get('fallback_used'):
                            raise ValueError('安装版使用了其他平台，请检查配置；演示已停止跟进')
                    except requests.HTTPError as exc:
                        if 400 <= exc.response.status_code < 500:
                            raise ValueError('安装版拒绝生成请求：' + str(exc.response.status_code))
                    except requests.RequestException:
                        pass  # 不重发；用已冻结ID回收响应。
                elif not task['submitted']:
                    task.update(status='unknown', error='演示服务重启；此项尚未提交，请新建一轮执行')
                    self.write_run(run)
                    continue
                deadline = time.monotonic() + 1200
                while time.monotonic() < deadline:
                    try:
                        current = self.request('GET', '/api/canvas-image-tasks/' + task['taskId']).json()
                    except requests.HTTPError as exc:
                        if exc.response.status_code == 404:
                            task.update(status='unknown', error='原任务暂不可查；不会自动再次提交，避免重复生成')
                            break
                        time.sleep(6)
                        continue
                    except requests.RequestException:
                        time.sleep(6)
                        continue
                    if current['status'] == 'succeeded':
                        result = current['result']
                        if result.get('provider_id') != 'shiying':
                            raise ValueError('实际平台与要求不符')
                        data = self.request('GET', result['images'][0], timeout=90).content
                        image = Image.open(io.BytesIO(data))
                        extension = '.png' if image.format == 'PNG' else '.jpg'
                        filename = key + '-' + task['key'] + extension
                        image.verify()
                        (self.data / 'assets' / filename).write_bytes(data)
                        task.update(status='succeeded', resultUrl='/assets/' + filename,
                                    elapsed=result.get('generation_elapsed_seconds'), model=result.get('model'))
                        break
                    if current['status'] == 'failed':
                        task.update(status='failed', error=str(current.get('error') or '生成失败')[:700])
                        break
                    time.sleep(6)
                else:
                    task.update(status='unknown', error='等待超时，保留原任务ID；未重复提交')
            except Exception as exc:
                task.update(status='unknown' if task.get('submitted') else 'failed', error=str(exc)[:700])
            self.write_run(run)
        run['status'] = 'complete'
        self.write_run(run)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def send(self, value, status=200, mime='application/json; charset=utf-8'):
        data = value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        lab = self.server.lab
        shared_files = {'/pose-layout.css': ROOT / 'static/css/pose-replicate-node.css',
                        '/software-theme.css': ROOT / 'static/css/studio-unified.css',
                        '/software-theme.js': ROOT / 'static/js/theme.js',
                        '/special-node.css': ROOT / 'static/css/canvas-special-nodes.css',
                        '/icons.js': ROOT / 'static/vendor/js/lucide.js',
                        '/replicate-node.js': ROOT / 'static/js/canvas-special-nodes.js'}
        if path in shared_files:
            file = shared_files[path]
            return self.send(file.read_bytes(), mime='text/css' if file.suffix == '.css' else 'application/javascript')
        if path == '/api/theme':
            return self.send(lab.theme())
        if path == '/api/app-settings':
            # 布局预览不提取深度、不安装模型；仅提供显示设置。
            return self.send({'depth_map_mode': 'person', 'depth_model_preference': 'auto'})
        if path == '/api/person-depth/component/status':
            return self.send({'ready': False, 'state': 'unavailable', 'install_available': False,
                              'message': '布局预览不启动深度组件'})
        if path in {'/', '/index.html', '/app.js', '/style.css', '/theme-sync.js'}:
            file = LAB / ('index.html' if path == '/' else path.lstrip('/'))
            return self.send(file.read_bytes(), mime=mimetypes.guess_type(str(file))[0] or 'text/plain')
        if path == '/api/bootstrap':
            with lab.lock:
                assets = [{k: v for k, v in asset.items() if k not in {'file', 'upstream'}} for asset in lab.assets.values()]
                runs = sorted([json.loads(p.read_text('utf-8')) for p in (lab.data / 'runs').glob('*.json')], key=lambda r: r['createdAt'], reverse=True)
                return self.send({'state': lab.state, 'assets': assets, 'roles': ROLES, 'runs': runs[:10],
                                  'liveReady': lab.ready, 'liveReason': lab.reason, 'models': lab.models,
                                  'previousResult': '/assets/previous-real.png' if (lab.data / 'assets/previous-real.png').is_file() else None})
        if path.startswith('/api/runs/'):
            try:
                run = lab.get_run(path.rsplit('/', 1)[-1])
                return self.send(run or {'detail': '运行不存在'}, 200 if run else 404)
            except ValueError as exc:
                return self.send({'detail': str(exc)}, 400)
        if path.startswith('/assets/'):
            file = (lab.data / 'assets' / path.removeprefix('/assets/')).resolve()
            if file.parent == (lab.data / 'assets').resolve() and file.is_file() and file.suffix in {'.jpg', '.png'}:
                return self.send(file.read_bytes(), mime='image/png' if file.suffix == '.png' else 'image/jpeg')
        return self.send({'detail': '不存在'}, 404)

    def do_POST(self):
        origin = self.headers.get('Origin')
        if origin and origin != 'http://' + self.headers.get('Host', ''):
            return self.send({'detail': '只接受演示页自身的请求'}, 403)
        parsed = urlsplit(self.path)
        path = parsed.path
        lab = self.server.lab
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= (20 * 1024 * 1024 if path in {'/api/assets', '/api/ai/upload'} else 2 * 1024 * 1024):
                raise ValueError('请求为空或文件过大；图片最大20MB')
            content = self.rfile.read(size)
            if path == '/api/ai/upload':
                message = BytesParser(policy=policy.default).parsebytes(
                    ('Content-Type: ' + self.headers.get('Content-Type', '') + '\r\n\r\n').encode() + content)
                files = [lab.asset('shared', part.get_filename() or '图片', part.get_payload(decode=True))
                         for part in message.iter_parts() if part.get_filename()]
                if not files:
                    raise ValueError('请选择图片')
                return self.send({'files': files})
            if path == '/api/assets':
                query = parse_qs(parsed.query)
                role = query.get('role', [''])[0]
                if role not in LABELS:
                    raise ValueError('未知素材分类')
                return self.send(lab.asset(role, query.get('name', ['图片'])[0], content))
            payload = json.loads(content)
            if path == '/api/state':
                if not isinstance(payload.get('groups'), dict):
                    raise ValueError('无效演示状态')
                with lab.lock:
                    lab.state = payload
                    lab.write('state.json', payload)
                return self.send({'saved': True})
            if path == '/api/plan':
                return self.send(build(payload, lab.assets))
            if path == '/api/runs':
                return self.send(lab.create_run(payload))
            return self.send({'detail': '不存在'}, 404)
        except (ValueError, KeyError, TypeError, OSError) as exc:
            return self.send({'detail': str(exc)}, 400)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=3037)
    parser.add_argument('--data-dir', type=Path, default=ROOT / '本地资料/产出/验证输出/batch-outfit-unified-confirmation-data')
    parser.add_argument('--upstream', default='http://127.0.0.1:3000')
    parser.add_argument('--sample-dir', type=Path)
    args = parser.parse_args()
    if urlsplit(args.upstream).hostname not in {'127.0.0.1', 'localhost', '::1'}:
        parser.error('只支持连接本机安装版')
    lab = Lab(args.data_dir.resolve(), args.upstream, args.sample_dir)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.lab = lab
    print(f'批量换装可操作演示 http://127.0.0.1:{args.port}/ · shiying ready={lab.ready}', flush=True)
    server.serve_forever()
