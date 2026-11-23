from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import sqlite3
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from socketserver import TCPServer
import urllib.error
import urllib.request
from urllib.parse import unquote, urlsplit

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PrivateFormat, PublicFormat, NoEncryption
from distribution.desktop_settings import startup_enabled, set_startup
from distribution.traffic import Traffic

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA = Path(os.environ.get('SHIYIN_DISTRIBUTION_DATA', 'D:/SHIYIN-Distribution'))
ALLOWED_ROOTS = ('app/web', 'app/backend/canvas-backend', 'app/skills')
DEPTH_BATCH_KIND = 'hot-depth-batch'
DEPTH_BATCH_ROOTS = ('SHIYIN-Depth-Batch.exe', 'worker', 'worker-overlays', 'scripts', 'runtime-manifest.json', 'model-download-manifest.json', 'PORTABLE.md')
MAX_SERVICE_LOGS = 1000


class ExclusiveHTTPServer(ThreadingHTTPServer):
    """Windows 禁止两个服务抢占同一个监听地址。"""
    allow_reuse_address = False

    def server_bind(self):
        if os.name == 'nt':
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        # HTTPServer.server_bind 会对 0.0.0.0 调用 getfqdn，在登录时
        # 触发慢速反向 DNS；本服务仅使用数值监听地址，无需解析主机名。
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


@contextmanager
def service_instance_lock(data):
    """Hold an OS file lock for the service lifetime; crashes release it automatically."""
    lock_path = Path(data).resolve() / '.service.lock'
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open('a+b') as handle:
        handle.seek(0)
        if os.name == 'nt':
            import msvcrt
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                yield False
                return
            try:
                yield True
            finally:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                yield False
                return
            try:
                yield True
            finally:
                fcntl.flock(handle, fcntl.LOCK_UN)


def existing_service_healthy(center):
    """Only accept an authenticated service using this data directory's token."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for path in ('health', 'status'):
        request = urllib.request.Request(
            f'http://127.0.0.1:{center.admin_port}/api/{path}',
            headers={'Authorization': 'Bearer ' + center.token},
        )
        try:
            with opener.open(request, timeout=2) as response:
                return response.status == 200
        except urllib.error.HTTPError as exc:
            if exc.code == 404 and path == 'health':
                continue
            return False
        except OSError:
            return False
    return False


def digest(path):
    with Path(path).open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + '.' + secrets.token_hex(6) + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    os.replace(temp, path)


def local_ip():
    # UDP connect 只查询路由，不发送数据；优先办公网，避免 VPN 默认路由。
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(('192.168.0.1', 9))
            return probe.getsockname()[0]
        except OSError:
            # 登录时网卡可能尚未就绪，主机名 DNS 解析会阻塞数十秒。
            # 离线时先提供本机管理能力，不在启动路径等待网络。
            return '127.0.0.1'


def relative_path(value, hot=False, depth_batch=False):
    if not isinstance(value, str) or not value or '\\' in value or ':' in value:
        raise ValueError('文件路径无效')
    parts = value.split('/')
    if any(p in ('', '.', '..') or p.endswith(('.', ' ')) for p in parts):
        raise ValueError('文件路径越界')
    if hot and value != 'SHIYIN AI.exe' and not any(value.startswith(p + '/') for p in ALLOWED_ROOTS):
        raise ValueError('热更新只能包含应用文件')
    if depth_batch and value not in DEPTH_BATCH_ROOTS and not any(value.startswith(p + '/') for p in DEPTH_BATCH_ROOTS if '.' not in p):
        raise ValueError('批量深度更新只能包含应用文件')
    return Path(*parts)


class Center:
    def __init__(self, data, port=3011, admin_port=3013):
        self.data = Path(data).resolve()
        self.data.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.config_path = self.data / 'settings.json'
        self.config = {'port': port, 'auto_start': True, 'theme': 'system',
                       'background_on_close': True, 'launch_at_login': startup_enabled(), 'start_hidden': True}
        if self.config_path.exists():
            self.config.update(json.loads(self.config_path.read_text('utf-8')))
        if not self.config.get('address'):
            self.config['address'] = local_ip()
        self.admin_port = admin_port
        self.server = None
        self.discovery = None
        self.zeroconf = None
        self.job = {'running': False, 'message': '', 'error': ''}
        self.started = time.time()
        self.desktop_action = {'sequence': 0, 'action': ''}
        token_path = self.data / 'admin-token'
        if not token_path.exists():
            token_path.write_text(secrets.token_urlsafe(36), 'ascii')
        self.token = token_path.read_text('ascii')
        key_path = self.data / 'signing-key'
        if not key_path.exists():
            key = Ed25519PrivateKey.generate()
            key_path.write_bytes(key.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption()))
        self.key = Ed25519PrivateKey.from_private_bytes(key_path.read_bytes())
        self.public_key = self.key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
        with self.db() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS releases (id TEXT PRIMARY KEY, kind TEXT, version TEXT,
                    manifest TEXT, state TEXT, created REAL);
                CREATE TABLE IF NOT EXISTS clients (ip TEXT PRIMARY KEY, seen REAL, version TEXT);
                CREATE TABLE IF NOT EXISTS logs (created REAL, message TEXT);
                CREATE TABLE IF NOT EXISTS release_summaries (id TEXT PRIMARY KEY, notes TEXT NOT NULL);
                CREATE TRIGGER IF NOT EXISTS release_summary_insert AFTER INSERT ON releases
                    BEGIN DELETE FROM release_summaries WHERE id=NEW.id; END;
                CREATE TRIGGER IF NOT EXISTS release_summary_update AFTER UPDATE OF manifest,id ON releases
                    BEGIN DELETE FROM release_summaries WHERE id=OLD.id OR id=NEW.id; END;
                CREATE TRIGGER IF NOT EXISTS release_summary_delete AFTER DELETE ON releases
                    BEGIN DELETE FROM release_summaries WHERE id=OLD.id; END;
            ''')
            # Keep the service log bounded so long-running installations cannot
            # exhaust disk space. This also trims logs accumulated by older builds.
            db.execute('DELETE FROM logs WHERE rowid NOT IN '
                       '(SELECT rowid FROM logs ORDER BY created DESC, rowid DESC LIMIT ?)',
                       (MAX_SERVICE_LOGS,))
        self.traffic = Traffic(self.db)
        self.blob_labels = None

    def touch_client(self, ip, version=''):
        with self.db() as db:
            db.execute('''INSERT INTO clients VALUES (?,?,?) ON CONFLICT(ip) DO UPDATE SET
                seen=excluded.seen, version=CASE WHEN excluded.version!='' THEN excluded.version ELSE clients.version END''',
                (ip, time.time(), version[:80]))

    def blob_label(self, sha):
        with self.lock:
            if self.blob_labels is None:
                labels = {}
                with self.db() as db:
                    releases = db.execute('SELECT kind,version,manifest FROM releases ORDER BY created').fetchall()
                for release in releases:
                    manifest = json.loads(json.loads(release['manifest'])['payload'])
                    for item in manifest['files']:
                        labels[item['sha256']] = f"{release['kind']} · {release['version']} · {item['path']}"
                    package = manifest.get('package')
                    if package:
                        labels[package['sha256']] = f"{release['kind']} · {release['version']} · {package['name']}"
                self.blob_labels = labels
            return self.blob_labels.get(sha, sha)

    def db(self):
        conn = sqlite3.connect(self.data / 'index.db', timeout=15)
        conn.row_factory = sqlite3.Row
        return conn

    def log(self, message):
        with self.db() as db:
            db.execute('INSERT INTO logs VALUES (?, ?)', (time.time(), str(message)))
            db.execute('DELETE FROM logs WHERE rowid NOT IN '
                       '(SELECT rowid FROM logs ORDER BY created DESC, rowid DESC LIMIT ?)',
                       (MAX_SERVICE_LOGS,))

    def start(self):
        with self.lock:
            if self.server:
                return
            server = ExclusiveHTTPServer(('0.0.0.0', int(self.config['port'])), self.handler(False))
            server.daemon_threads = True
            self.server = server
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.advertise()
            self.log('分发服务启动：' + self.url)

    @property
    def url(self):
        return f"http://{self.config['address']}:{self.config['port']}"

    def stop(self):
        with self.lock:
            server, self.server = self.server, None
            if self.discovery:
                self.discovery.close()
                self.discovery = None
            if self.zeroconf:
                self.zeroconf.close()
                self.zeroconf = None
            if server:
                server.shutdown()
                server.server_close()
                self.log('分发服务已停止')
            self.traffic.flush()

    def advertise(self):
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.bind(('0.0.0.0', 3012))
            sock.settimeout(1)
            self.discovery = sock
            def respond():
                while self.discovery is sock:
                    try:
                        raw, addr = sock.recvfrom(2048)
                        if raw == b'SHIYIN-DISCOVER-2':
                            sock.sendto(json.dumps({'url': self.url, 'public_key': self.public_key}).encode(), addr)
                    except socket.timeout:
                        continue
                    except OSError:
                        break
            threading.Thread(target=respond, daemon=True).start()
        except OSError as exc:
            self.log('UDP 发现不可用：' + str(exc))
        # mDNS 初始化和注册可能等待尚未就绪的网卡，不能阻塞管理接口。
        # 用当前 server 标识本轮启动，停止/重启后迟到的注册必须自行回收。
        threading.Thread(target=self.advertise_mdns, args=(self.server,), daemon=True).start()

    def advertise_mdns(self, server):
        zc = None
        try:
            from zeroconf import ServiceInfo, Zeroconf
            zc = Zeroconf()
            zc.register_service(ServiceInfo('_shiyin-update._tcp.local.',
                'SHIYIN._shiyin-update._tcp.local.', addresses=[socket.inet_aton(self.config['address'])],
                port=int(self.config['port']), properties={'public_key': self.public_key}))
            with self.lock:
                if self.server is server and server is not None:
                    self.zeroconf = zc
                    zc = None
        except Exception as exc:
            self.log('mDNS 不可用，使用 UDP/IP：' + str(exc))
        finally:
            if zc is not None:
                zc.close()

    def status(self):
        # 历史清单只在首次读取或内容变更时解析；外部管理脚本更新也由触发器失效。
        with self.lock, self.db() as db:
            releases = [dict(r) for r in db.execute('''SELECT r.id,r.kind,r.version,r.state,r.created,s.notes
                FROM releases r LEFT JOIN release_summaries s ON s.id=r.id ORDER BY r.created DESC''')]
            for release in releases:
                if release['notes'] is None:
                    raw = db.execute('SELECT manifest FROM releases WHERE id=?', (release['id'],)).fetchone()[0]
                    release['notes'] = str(json.loads(json.loads(raw)['payload']).get('notes') or '')
                    db.execute('INSERT OR REPLACE INTO release_summaries VALUES (?,?)',
                               (release['id'], release['notes']))
            clients = [dict(r) for r in db.execute('SELECT * FROM clients ORDER BY seen DESC')]
            logs = [dict(r) for r in db.execute('SELECT * FROM logs ORDER BY created DESC LIMIT 100')]
        target = next((release['version'] for release in releases
            if release['kind'] == 'hot' and release['state'] == 'published'), '')
        for client in clients:
            reported = client['version'].rsplit('/', 1)[-1].strip()
            installed = reported if re.fullmatch(r'\d{14}', reported) else ''
            client.update(target_version=target, update_state=
                'current' if target and installed and installed >= target else
                'outdated' if target and installed else 'unknown')
        return {'running': bool(self.server), 'url': self.url, 'public_key': self.public_key,
                'settings': self.config, 'releases': releases, 'clients': clients, 'logs': logs,
                'job': dict(self.job), 'data': str(self.data), 'uptime': int(time.time() - self.started),
                'desktop_action': dict(self.desktop_action), 'traffic': self.traffic.snapshot(),
                'target_version': target}

    def desktop_status(self):
        return {'running': bool(self.server), 'settings': dict(self.config),
                'desktop_action': dict(self.desktop_action)}

    def launch_job(self, action):
        with self.lock:
            if self.job['running']:
                raise ValueError('已有导入任务正在执行')
            self.job = {'running': True, 'message': '正在校验并导入文件…', 'error': ''}
        def run():
            try:
                action()
                self.job['message'] = '校验与发布完成'
            except Exception as exc:
                self.job['error'] = str(exc)
                self.log('导入失败：' + str(exc))
            finally:
                self.job['running'] = False
        threading.Thread(target=run, daemon=True).start()

    def blob(self, path, expected=None):
        sha = digest(path)
        if expected and sha != expected:
            raise ValueError(f'校验失败：{Path(path).name}')
        target = self.data / 'blobs' / sha
        target.parent.mkdir(exist_ok=True)
        if not target.exists():
            temp = target.with_suffix('.' + secrets.token_hex(6) + '.part')
            shutil.copyfile(path, temp)
            if digest(temp) != sha:
                temp.unlink()
                raise ValueError('导入过程中源文件发生变化')
            os.replace(temp, target)
        return sha

    def import_release(self, source, kind, notes=''):
        if kind in ('hot-bootstrap', 'hot-updater'):
            raise ValueError('旧更新器发布路线已停用，请发布2.0.0或更高版本的全量基准包')
        source = Path(source).resolve(strict=True)
        files = []
        if kind in ('hot', 'hot-bootstrap', 'hot-updater', DEPTH_BATCH_KIND):
            manifest = json.loads((source / 'manifest.json').read_text('utf-8-sig'))
            version = str(manifest['version'])
            if not re.fullmatch(r'\d{14}', version):
                raise ValueError('热更新版本必须为14位时间序号')
            if kind != DEPTH_BATCH_KIND and not re.fullmatch(r'\d+\.\d+\.\d+', str(manifest.get('min_desktop_version', ''))):
                raise ValueError('缺少有效的最低桌面基线版本')
            if kind == DEPTH_BATCH_KIND and manifest.get('product') != 'depth-batch':
                raise ValueError('批量深度更新产品标识无效')
            if not isinstance(manifest.get('files'), list) or not 0 < len(manifest['files']) <= 20000:
                raise ValueError('热更新文件数量无效')
            protocol = manifest.get('protocol_version')
            if protocol not in (2, 3) or (kind == 'hot-bootstrap' and protocol != 2) or (kind == 'hot-updater' and protocol != 3):
                raise ValueError('热更新协议版本无效')
            if protocol == 2 and manifest.get('package') is not None:
                raise ValueError('旧协议不能包含增量包字段')
            for item in manifest['files']:
                if not isinstance(item.get('size'), int) or item['size'] < 0 or not re.fullmatch(r'[0-9a-f]{64}', str(item.get('sha256', ''))):
                    raise ValueError('文件大小或 SHA-256 格式无效')
                rel = relative_path(item['path'], hot=kind != DEPTH_BATCH_KIND, depth_batch=kind == DEPTH_BATCH_KIND)
                files.append(dict(item))
            roots = manifest.get('prune_roots', [])
            allowed_roots = DEPTH_BATCH_ROOTS if kind == DEPTH_BATCH_KIND else ALLOWED_ROOTS
            if any(r not in allowed_roots for r in roots):
                raise ValueError('清理目录超出应用白名单')
            if kind == 'hot-bootstrap':
                if roots or len(files) != 1 or files[0]['path'] != 'SHIYIN AI.exe':
                    raise ValueError('更新器引导包只能包含桌面主程序')
            if protocol == 3:
                package = manifest.get('package')
                package_pattern = r'SHIYIN-Depth-Batch-Update-\d{14}\.shiyin-update' if kind == DEPTH_BATCH_KIND else r'SHIYIN-Hot-Update-\d{14}\.shiyin-update'
                if not isinstance(package, dict) or not re.fullmatch(package_pattern, str(package.get('name', ''))):
                    raise ValueError('缺少有效的单包信息')
                if not isinstance(package.get('size'), int) or package['size'] <= 0 or not re.fullmatch(r'[0-9a-f]{64}', str(package.get('sha256', ''))):
                    raise ValueError('增量包大小或 SHA-256 无效')
                package_path = (source / package['name']).resolve(strict=True)
                package_path.relative_to(source)
                if package_path.stat().st_size != package['size']:
                    raise ValueError('增量包大小不匹配')
                self.blob(package_path, package['sha256'])
                expected = {item['path']: item for item in files}
                with zipfile.ZipFile(package_path) as archive:
                    entries = [entry for entry in archive.infolist() if not entry.is_dir()]
                    if len(entries) != len(files) or len({entry.filename for entry in entries}) != len(entries):
                        raise ValueError('增量包文件数量或路径重复')
                    for entry in entries:
                        relative_path(entry.filename, hot=kind != DEPTH_BATCH_KIND, depth_batch=kind == DEPTH_BATCH_KIND)
                        item = expected.get(entry.filename)
                        if not item or entry.file_size != item['size']:
                            raise ValueError('增量包包含清单外文件或大小不匹配：' + entry.filename)
                        with archive.open(entry) as handle:
                            sha = hashlib.file_digest(handle, 'sha256').hexdigest()
                        if sha != item['sha256']:
                            raise ValueError('增量包文件校验失败：' + entry.filename)
            else:
                for item in files:
                    rel = relative_path(item['path'], hot=True)
                    path = (source / 'files' / rel).resolve(strict=True)
                    path.relative_to((source / 'files').resolve())
                    if path.stat().st_size != item['size']:
                        raise ValueError('文件大小不匹配：' + item['path'])
                    self.blob(path, item['sha256'])
        elif kind in ('video-depth-runtime', 'video-depth') and (source / 'manifest.json').is_file() and json.loads(
            (source / 'manifest.json').read_text('utf-8-sig')
        ).get('schema_version') == 2:
            manifest = json.loads((source / 'manifest.json').read_text('utf-8-sig'))
            if manifest.get('schema_version') != 2 or manifest.get('component') != kind:
                raise ValueError('组件清单版本或名称无效')
            version = str(manifest.get('version') or '')
            if not re.fullmatch(r'\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?', version):
                raise ValueError('组件版本无效')
            variants = manifest.get('variants')
            packages = manifest.get('packages')
            if not isinstance(variants, list) or not variants or not isinstance(packages, list) or not packages:
                raise ValueError('组件清单缺少 variants 或 packages')
            package_ids = set()
            public_packages = []
            for item in packages:
                package_id = str(item.get('id') or '') if isinstance(item, dict) else ''
                file_name = str(item.get('file') or '') if isinstance(item, dict) else ''
                if not re.fullmatch(r'[0-9A-Za-z._-]+', package_id) or package_id in package_ids:
                    raise ValueError('组件下载包 id 无效或重复')
                rel = relative_path(file_name)
                package_path = (source / rel).resolve(strict=True)
                package_path.relative_to(source)
                size = package_path.stat().st_size
                sha = digest(package_path)
                if int(item.get('size') or 0) != size or str(item.get('sha256') or '').lower() != sha:
                    raise ValueError('组件下载包大小或 SHA-256 不匹配：' + package_id)
                self.blob(package_path, sha)
                package_ids.add(package_id)
                public_packages.append({
                    'id': package_id, 'size': size, 'sha256': sha,
                    'target_path': str(item.get('target_path') or ''),
                })
                files.append({'path': file_name, 'size': size, 'sha256': sha})
            for variant in variants:
                ids = variant.get('packages') if isinstance(variant, dict) else None
                if not isinstance(ids, list) or not ids or any(str(value) not in package_ids for value in ids):
                    raise ValueError('组件变体引用了未知下载包')
            manifest = {
                key: manifest[key] for key in (
                    'schema_version', 'component', 'version', 'license_notice', 'variants'
                ) if key in manifest
            }
            manifest.update(protocol_version=2, packages=public_packages)
        elif kind == 'cutout-runtime' and (source / 'manifest.json').is_file():
            manifest = json.loads((source / 'manifest.json').read_text('utf-8-sig'))
            if manifest.get('component') != kind or not re.fullmatch(r'\d+\.\d+\.\d+', str(manifest.get('version') or '')):
                raise ValueError('抠图运行时清单无效')
            packages = manifest.get('packages')
            if not isinstance(packages, list) or len(packages) != 1:
                raise ValueError('抠图运行时必须包含一个下载包')
            item = packages[0]
            package_id = str(item.get('id') or '') if isinstance(item, dict) else ''
            filename = Path(str((item or {}).get('file') or 'shiyin-cutout-runtime-1.0.0-windows-x64.zip')).name
            package_path = (source / filename).resolve(strict=True)
            package_path.relative_to(source)
            sha = digest(package_path)
            if int(item.get('size') or 0) != package_path.stat().st_size or str(item.get('sha256') or '').lower() != sha:
                raise ValueError('抠图运行时下载包大小或 SHA-256 不匹配')
            self.blob(package_path, sha)
            files.append({'path': filename, 'size': package_path.stat().st_size, 'sha256': sha})
            version = str(manifest['version'])
            manifest = {'protocol_version': 3, 'component': kind, 'version': version,
                        'packages': [{'id': package_id, 'size': package_path.stat().st_size, 'sha256': sha}],
                        'required_paths': manifest.get('required_paths') or [], 'command': manifest.get('command') or []}
        elif kind in ('person-depth', 'video-depth'):
            current = source / 'current.json'
            if current.exists():
                current_data = json.loads(current.read_text('utf-8'))
                installation = (source / 'installations' / current_data['installation']).resolve(strict=True)
                installation.relative_to(source / 'installations')
                source = installation
            version = time.strftime('%Y%m%d%H%M%S')
            for path in sorted(source.rglob('*')):
                if path.is_file():
                    path.resolve().relative_to(source)
                    rel = path.relative_to(source).as_posix()
                    relative_path(rel)
                    files.append({'path': rel, 'size': path.stat().st_size, 'sha256': self.blob(path)})
            manifest = {'protocol_version': 1, 'component': kind, 'version': version, 'installation': version}
        elif kind == 'full':
            match = re.fullmatch(r'SHIYIN-AI-Setup-(\d+\.\d+\.\d+)\.exe', source.name)
            if not match:
                raise ValueError('请选择正式全量安装包')
            version = match[1]
            files = [{'path': source.name, 'size': source.stat().st_size, 'sha256': self.blob(source)}]
            manifest = {'version': version}
        else:
            raise ValueError('未知资源类型')
        paths = [f['path'].lower() for f in files]
        if not files or len(set(paths)) != len(paths):
            raise ValueError('文件清单为空或有重复路径')
        manifest.update(files=files, total_bytes=sum(f['size'] for f in files), notes=notes)
        release_id = kind + '-' + version
        raw = json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))
        envelope = json.dumps({'payload': raw, 'signature': self.key.sign(raw.encode()).hex(), 'public_key': self.public_key})
        with self.db() as db:
            if db.execute('SELECT 1 FROM releases WHERE id=?', (release_id,)).fetchone():
                raise ValueError('此版本已存在，请使用新的版本号')
            db.execute("UPDATE releases SET state='archived' WHERE kind=? AND state='published'", (kind,))
            db.execute('INSERT INTO releases VALUES (?,?,?,?,?,?)', (release_id, kind, version, envelope, 'published', time.time()))
        with self.lock:
            self.blob_labels = None
        self.log('已发布 ' + release_id + f'，{len(files)} 个文件')

    def active(self, kind):
        with self.db() as db:
            row = db.execute("SELECT * FROM releases WHERE kind=? AND state='published' ORDER BY created DESC LIMIT 1", (kind,)).fetchone()
        return dict(row) if row else None

    def hot_release_for(self, installed_version='', desktop_version=''):
        target = self.active('hot')
        if not target or (installed_version and target['version'] <= installed_version):
            return None
        desktop = tuple(map(int, desktop_version.split('.'))) if re.fullmatch(r'\d+\.\d+\.\d+', desktop_version) else None
        with self.db() as db:
            rows = db.execute(
                "SELECT * FROM releases WHERE kind='hot' AND state IN ('published','archived') "
                "AND version>? AND version<=? ORDER BY version DESC",
                (installed_version, target['version']),
            ).fetchall()
        for row in rows:
            release = dict(row)
            manifest = json.loads(json.loads(release['manifest'])['payload'])
            paths = {str(item.get('path') or '') for item in manifest.get('files', [])}
            if 'SHIYIN AI.exe' in paths and any(path.startswith('app/backend/canvas-backend/') for path in paths):
                minimum = tuple(map(int, manifest['min_desktop_version'].split('.')))
                if desktop and desktop < minimum:
                    continue
                return release
        manifest = json.loads(json.loads(target['manifest'])['payload'])
        minimum = tuple(map(int, manifest['min_desktop_version'].split('.')))
        return target if not desktop or desktop >= minimum else None

    def handler(self, admin):
        owner = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def json(self, value, status=200, headers=None):
                raw = json.dumps(value, ensure_ascii=False).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(raw)))
                self.send_header('Cache-Control', 'no-store')
                for name, header_value in (headers or {}).items():
                    self.send_header(name, str(header_value))
                self.end_headers()
                self.wfile.write(raw)

            def authenticated(self):
                return secrets.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + owner.token)

            def do_POST(self):
                path = urlsplit(self.path).path
                if not admin and path == '/v1/bug-reports':
                    return self.json({'error': '客户端反馈与运行状态收集已停用'}, 410)
                if not admin or not self.authenticated():
                    return self.json({'error': '需要本机管理授权'}, 403)
                try:
                    size = int(self.headers.get('Content-Length', 0))
                    if size > 65536:
                        raise ValueError('请求过大')
                    body = json.loads(self.rfile.read(size) or b'{}')
                    if path == '/api/start': owner.start()
                    elif path == '/api/stop': owner.stop()
                    elif path == '/api/restart':
                        owner.stop()
                        owner.start()
                    elif path == '/api/import':
                        owner.launch_job(lambda: owner.import_release(body['source'], body['kind'], body.get('notes', '')))
                    elif path == '/api/release':
                        with owner.db() as db:
                            row = db.execute('SELECT * FROM releases WHERE id=?', (body['id'],)).fetchone()
                            if not row: raise ValueError('资源不存在')
                            state = body['state']
                            if state not in ('published', 'paused'): raise ValueError('状态无效')
                            if state == 'published':
                                db.execute("UPDATE releases SET state='archived' WHERE kind=? AND state='published'", (row['kind'],))
                            db.execute('UPDATE releases SET state=? WHERE id=?', (state, body['id']))
                        owner.log(body['id'] + ' → ' + state)
                    elif path == '/api/desktop-action':
                        action = body.get('action')
                        if action not in ('show', 'background', 'close'):
                            raise ValueError('桌面操作无效')
                        owner.desktop_action = {'sequence': owner.desktop_action['sequence'] + 1, 'action': action}
                    elif path == '/api/settings':
                        port = int(body.get('port', owner.config['port']))
                        address = str(body.get('address', owner.config['address']))
                        if not 1024 <= port <= 65534 or port in (3012, owner.admin_port): raise ValueError('端口无效或与管理端口冲突')
                        ipaddress.IPv4Address(address)
                        if 'address' in body:
                            with socket.socket() as probe: probe.bind((address, 0))
                        next_config = dict(owner.config, port=port, address=address)
                        theme = body.get('theme', owner.config['theme'])
                        if theme not in ('system', 'dark', 'light'):
                            raise ValueError('主题无效')
                        next_config['theme'] = theme
                        for field in ('auto_start', 'background_on_close', 'launch_at_login', 'start_hidden'):
                            if field in body:
                                if not isinstance(body[field], bool):
                                    raise ValueError('开关参数必须为布尔值')
                                next_config[field] = body[field]
                        if 'launch_at_login' in body:
                            set_startup(next_config['launch_at_login'])
                        atomic_json(owner.config_path, next_config)
                        owner.config = next_config
                    else: return self.json({'error': '接口不存在'}, 404)
                    return self.json(owner.status())
                except Exception as exc:
                    return self.json({'error': str(exc)}, 400)

            def do_GET(self):
                try:
                    path = unquote(urlsplit(self.path).path)
                    if admin:
                        if path == '/api/health':
                            if not self.authenticated(): return self.json({'error': '需要管理授权'}, 403)
                            return self.json({'ok': True})
                        if path == '/api/desktop-status':
                            if not self.authenticated(): return self.json({'error': '需要管理授权'}, 403)
                            return self.json(owner.desktop_status())
                        if path == '/api/status':
                            if not self.authenticated(): return self.json({'error': '需要管理授权'}, 403)
                            return self.json(owner.status())
                        if path in ('/', '/panel.js', '/panel.css', '/distribution.png'):
                            name = {'/': 'panel.html', '/panel.js': 'panel.js', '/panel.css': 'panel.css', '/distribution.png': 'assets/distribution.png'}[path]
                            raw = (Path(__file__).parent / name).read_bytes()
                            self.send_response(200)
                            self.send_header('Content-Type', {'/': 'text/html; charset=utf-8', '/panel.js': 'text/javascript', '/panel.css': 'text/css', '/distribution.png': 'image/png'}[path])
                            self.send_header('Content-Length', str(len(raw)))
                            self.send_header('Cache-Control', 'no-store')
                            self.end_headers()
                            return self.wfile.write(raw)
                        return self.json({'error': '不存在'}, 404)
                    if path == '/health':
                        return self.json({'ok': True, 'url': owner.url, 'public_key': owner.public_key, 'protocol': 3})
                    if path == '/':
                        full = owner.active('full')
                        download = ('<p><a style="color:#8fe0b4" href="/update/files/SHIYIN-AI-Setup-'
                                    + full['version'] + '.exe">下载 SHIYIN AI ' + full['version'] + ' 基准安装包</a></p>') if full else '<p>基准安装包正在准备，请稍后再试。</p>'
                        raw = ('<!doctype html><meta charset="utf-8"><title>SHIYIN 局域网下载</title>'
                               '<body style="background:#12191f;color:#e5eef5;font:16px sans-serif;padding:60px">'
                               '<h1>SHIYIN 局域网下载</h1><p>所有旧版本均可升级：保存并退出软件，下载基准安装包，选择原安装目录覆盖安装，保留 data 中的工程、媒体和配置。</p>'
                               + download + '<p>安装后检查更新即可补齐最新版。具备单包热更新能力的2.0.x可直接在软件内更新；更早版本或检查更新失败时使用上述覆盖安装路径。</p>').encode('utf-8')
                        self.send_response(200)
                        self.send_header('Content-Type','text/html; charset=utf-8')
                        self.send_header('Content-Length',str(len(raw)))
                        self.end_headers()
                        return self.wfile.write(raw)
                    if path == '/SHIYIN-Hot-Update.exe':
                        return self.json({'error': '旧迁移工具已停用，请从首页下载当前基准安装包覆盖升级'}, 410)
                    if path == '/hot-update/manifest.json':
                        return self.json({'error': '请从首页下载当前基准安装包，在原安装目录覆盖升级并保留data'}, 409)
                    if path == '/v1/catalog' and 'product=depth-batch' in urlsplit(self.path).query:
                        owner.touch_client(self.client_address[0], self.headers.get('X-Shiyin-Version', ''))
                        release = owner.active(DEPTH_BATCH_KIND)
                        if not release:
                            return self.json({'release': None})
                        return self.json(json.loads(release['manifest']))
                    if path == '/v1/catalog':
                        owner.touch_client(self.client_address[0], self.headers.get('X-Shiyin-Version', ''))
                        capabilities = {value.strip() for value in self.headers.get('X-Shiyin-Capabilities', '').split(',')}
                        release = None
                        reported = self.headers.get('X-Shiyin-Version', '')
                        parts = reported.split('/', 1)
                        desktop = parts[0].strip()
                        installed = parts[1].strip() if len(parts) > 1 and re.fullmatch(r'\d{14}', parts[1].strip()) else ''
                        if re.fullmatch(r'\d+\.\d+\.\d+', desktop) and {'package-v3', 'fast-extract-v1'} <= capabilities:
                            candidate = owner.hot_release_for(installed, desktop)
                            if candidate:
                                manifest = json.loads(json.loads(candidate['manifest'])['payload'])
                                minimum = max((2, 0, 0), tuple(map(int, manifest['min_desktop_version'].split('.'))))
                                if manifest.get('protocol_version') == 3 and tuple(map(int, desktop.split('.'))) >= minimum:
                                    release = candidate
                        target = owner.active('hot')
                        target_version = target['version'] if target else release['version'] if release else ''
                        catalog = json.loads(release['manifest']) if release else {'release': None}
                        if release:
                            plan_payload = json.dumps({'protocol_version': 1, 'target_version': target_version},
                                ensure_ascii=False, separators=(',', ':'))
                            catalog.update(plan_payload=plan_payload,
                                plan_signature=owner.key.sign(plan_payload.encode()).hex())
                        return self.json(catalog,
                            headers={'X-Shiyin-Plan-Target': target_version})
                    if path.startswith('/v1/blobs/'):
                        sha = path.removeprefix('/v1/blobs/')
                        if not re.fullmatch(r'[0-9a-f]{64}', sha): raise ValueError('哈希无效')
                        return self.file(owner.data / 'blobs' / sha, owner.blob_label(sha))
                    if path.startswith('/hot-depth-batch/packages/'):
                        release = owner.active(DEPTH_BATCH_KIND)
                        if not release: return self.json({'error': '批量深度更新尚未发布'}, 404)
                        manifest = json.loads(json.loads(release['manifest'])['payload'])
                        name = path.removeprefix('/hot-depth-batch/packages/')
                        package = manifest.get('package', {})
                        if name != package.get('name'): return self.json({'error': '更新包不在发布清单'}, 404)
                        return self.file(owner.data / 'blobs' / package['sha256'])
                    for kind in ('person-depth', 'video-depth', 'video-depth-runtime', 'cutout-runtime'):
                        if path.startswith('/' + kind + '/'):
                            release = owner.active(kind)
                            if not release: return self.json({'error': '组件尚未发布'}, 404)
                            manifest = json.loads(json.loads(release['manifest'])['payload'])
                            if path == '/' + kind + '/manifest.json':
                                owner.touch_client(self.client_address[0], self.headers.get('X-Shiyin-Version', ''))
                                if manifest.get('protocol_version') == 2:
                                    return self.json(json.loads(release['manifest']))
                                return self.json(manifest)
                            if manifest.get('protocol_version') in (2, 3) and path.startswith('/' + kind + '/packages/'):
                                package_id = path.removeprefix('/' + kind + '/packages/')
                                item = next((p for p in manifest.get('packages', []) if p['id'] == package_id), None)
                                if not item: return self.json({'error': '下载包不在发布清单'}, 404)
                                return self.file(owner.data / 'blobs' / item['sha256'])
                            rel = path.removeprefix('/' + kind + '/files/')
                            relative_path(rel)
                            item = next((f for f in manifest['files'] if f['path'] == rel), None)
                            if not item: return self.json({'error': '文件不在发布清单'}, 404)
                            return self.file(owner.data / 'blobs' / item['sha256'])
                    if path == '/update/manifest.json':
                        release = owner.active('full')
                        if not release: return self.json({'error': '暂无全量包'}, 404)
                        manifest = json.loads(json.loads(release['manifest'])['payload'])
                        item = manifest['files'][0]
                        checksum = f"{item['sha256']}  {item['path']}\n"
                        return self.json({'tag_name': 'v' + release['version'], 'draft': False, 'prerelease': False, 'body': manifest.get('notes', ''), 'assets': [
                            {'name': item['path'], 'size': item['size'], 'browser_download_url': owner.url + '/update/files/' + item['path']},
                            {'name': item['path'] + '.sha256', 'size': len(checksum), 'browser_download_url': owner.url + '/update/files/' + item['path'] + '.sha256'}]})
                    if path.startswith('/update/files/'):
                        release = owner.active('full')
                        if not release: return self.json({'error': '暂无全量包'}, 404)
                        item = json.loads(json.loads(release['manifest'])['payload'])['files'][0]
                        name = path.removeprefix('/update/files/')
                        if name == item['path']: return self.file(owner.data / 'blobs' / item['sha256'])
                        if name == item['path'] + '.sha256':
                            raw = f"{item['sha256']}  {item['path']}\n".encode()
                            self.send_response(200)
                            self.send_header('Content-Length', str(len(raw)))
                            self.end_headers()
                            return self.wfile.write(raw)
                    return self.json({'error': '不存在'}, 404)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                except Exception as exc:
                    self.json({'error': str(exc)}, 400)

            def file(self, path, resource=None):
                if not path.is_file(): return self.json({'error': '文件不存在'}, 404)
                size = path.stat().st_size
                start, end = 0, size - 1
                ranged = self.headers.get('Range', '')
                if ranged:
                    match = re.fullmatch(r'bytes=(\d+)-(\d*)', ranged)
                    if not match or int(match[1]) >= size:
                        return self.json({'error': 'Range 越界'}, 416)
                    start = int(match[1])
                    end = min(int(match[2]) if match[2] else end, end)
                    if end < start: return self.json({'error': 'Range 无效'}, 416)
                self.send_response(206 if ranged else 200)
                self.send_header('Content-Length', str(max(0, end - start + 1)))
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('ETag', '"' + path.name + '"')
                self.send_header('Accept-Ranges', 'bytes')
                if ranged: self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
                self.end_headers()
                owner.touch_client(self.client_address[0], self.headers.get('X-Shiyin-Version', ''))
                total = max(0, end - start + 1)
                key = owner.traffic.begin(self.client_address[0], resource or unquote(urlsplit(self.path).path), total, start, size)
                remaining = total
                self.connection.settimeout(30)
                try:
                    with path.open('rb') as handle:
                        handle.seek(start)
                        while remaining > 0:
                            chunk = handle.read(min(256 * 1024, remaining))
                            if not chunk: break
                            view = memoryview(chunk)
                            while view:
                                sent = self.connection.send(view)
                                if not sent: raise ConnectionResetError('下载连接关闭')
                                owner.traffic.advance(key, sent)
                                remaining -= sent
                                view = view[sent:]
                except OSError:
                    # 响应头已发送，不再向文件流追加 JSON 错误内容。
                    pass
                finally:
                    owner.traffic.finish(key, remaining == 0)
        return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', type=Path, default=DEFAULT_DATA)
    parser.add_argument('--port', type=int, default=3011)
    parser.add_argument('--admin-port', type=int, default=3013)
    args = parser.parse_args()
    with service_instance_lock(args.data) as acquired:
        if not acquired:
            return
        print('正在初始化分发数据', flush=True)
        center = Center(args.data, args.port, args.admin_port)
        print('分发数据初始化完成，正在绑定管理端口', flush=True)
        try:
            admin = ExclusiveHTTPServer(('127.0.0.1', args.admin_port), center.handler(True))
        except OSError as exc:
            if exc.errno in (98, 10048) and existing_service_healthy(center):
                center.log('管理端口已有同一分发服务，跳过重复启动')
                return
            raise
        admin.daemon_threads = True
        if center.config['auto_start']:
            try: center.start()
            except OSError as exc: center.log('启动失败，请检查端口占用：' + str(exc))
        print('管理接口已就绪，网络广播在后台注册', flush=True)
        try:
            admin.serve_forever()
        except BaseException as exc:
            atomic_json(center.data / 'service-error.json', {
                'error': f'{type(exc).__name__}: {exc}', 'time': time.time()
            })
            raise
        finally:
            center.stop()
            admin.server_close()


if __name__ == '__main__':
    main()
