"""上游参考图库的永久离线副本、校验和增量同步；不接触用户素材。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from collections import deque
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
from threading import Lock, RLock, Thread
import time
from urllib.parse import quote
import uuid

import httpx
from fastapi import HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

KINDS = ('portrait', 'costume', 'pose')
REPOSITORY = 'anhao/ai-pose-gallery-zh'
FILE_PREFIX = '/api/pose-gallery/files/'
ACTIVE = {'checking', 'downloading', 'publishing'}


def safe_path(value):
    if not isinstance(value, str) or '\\' in value or ':' in value or '\0' in value:
        raise ValueError('图库文件路径无效')
    path = PurePosixPath(value)
    if path.is_absolute() or any(part in ('', '.', '..') for part in value.split('/')):
        raise ValueError('图库文件路径无效')
    if value != 'LICENSE' and path.parts[0] not in ('img', 'thumbs', 'data'):
        raise ValueError('不是上游图库文件')
    return path.as_posix()


def fingerprint(path):
    size = path.stat().st_size
    blob = hashlib.sha1(f'blob {size}\0'.encode())
    checksum = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(256 * 1024), b''):
            blob.update(chunk)
            checksum.update(chunk)
    return {'git_sha': blob.hexdigest(), 'sha256': checksum.hexdigest(), 'size': size, 'mtime_ns': path.stat().st_mtime_ns}


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    temporary.replace(path)


class GalleryCache:
    def __init__(self, root: Path, baseline: Path, *, client_factory=None, workers=6, snapshot_manifest=None, snapshot_client_factory=None):
        self.root, self.baseline = Path(root).resolve(), Path(baseline).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock, self.save_lock = RLock(), Lock()
        self.workers = max(1, min(8, workers))
        self.snapshot_manifest = snapshot_manifest
        self.snapshot_client_factory = snapshot_client_factory
        self.client_factory = client_factory or (lambda: httpx.Client(timeout=httpx.Timeout(45, connect=15), follow_redirects=True,
            headers={'User-Agent': 'SHIYIN-AI-Pose-Gallery/1', 'Accept': 'application/vnd.github+json'}))
        # index.json（约 3MB）与基线 manifest（约 2MB）改为首次使用时才解析，启动阶段不读。
        self._loaded = False
        self._load_lock = Lock()
        self._index, self._entry_meta, self._last_success, self._baseline_files = {}, {}, 0, {}
        self.state = {'status': 'idle', 'progress': 0, 'kind': 'all', 'downloaded_bytes': 0, 'total_bytes': 0,
                      'completed_files': 0, 'total_files': 0, 'downloaded_files': 0, 'message': '本地图库可离线使用', 'error': ''}
        self.samples = deque()
        self.inflight = {}
        self.download_started = 0.0
        self.last_checkpoint = 0.0
        self.thread = None

    def _ensure_loaded(self):
        if self._loaded:
            return
        with self._load_lock:
            if self._loaded:
                return
            index, entry_meta, last_success, baseline_files = {}, {}, 0, {}
            try:
                saved = json.loads((self.root / 'index.json').read_text(encoding='utf-8'))
                index, entry_meta = saved.get('files', {}), saved.get('entries', {})
                last_success = float(saved.get('last_success', 0))
            except (OSError, ValueError, TypeError):
                index, entry_meta, last_success = {}, {}, 0
            try:
                manifest = json.loads((self.baseline / 'manifest.json').read_text(encoding='utf-8'))
                baseline_files = {safe_path(row['path']): row for row in manifest.get('files', [])}
            except (OSError, ValueError, KeyError):
                baseline_files = {}
            self._index, self._entry_meta, self._last_success = index, entry_meta, last_success
            self._baseline_files = baseline_files
            self._loaded = True

    @property
    def index(self):
        self._ensure_loaded()
        return self._index

    @index.setter
    def index(self, value):
        self._ensure_loaded()
        self._index = value

    @property
    def entry_meta(self):
        self._ensure_loaded()
        return self._entry_meta

    @entry_meta.setter
    def entry_meta(self, value):
        self._ensure_loaded()
        self._entry_meta = value

    @property
    def last_success(self):
        self._ensure_loaded()
        return self._last_success

    @last_success.setter
    def last_success(self, value):
        self._ensure_loaded()
        self._last_success = value

    @property
    def baseline_files(self):
        self._ensure_loaded()
        return self._baseline_files

    @baseline_files.setter
    def baseline_files(self, value):
        self._ensure_loaded()
        self._baseline_files = value

    def _path(self, base, relative):
        relative = safe_path(relative)
        result = (base / relative).resolve()
        if not result.is_relative_to(base.resolve()):
            raise ValueError('图库路径越界')
        return result

    def _candidates(self, relative):
        paths = [self._path(self.root / 'files', relative)]
        if relative in self.baseline_files:
            paths.append(self._path(self.baseline, relative))
        return paths

    def resolve(self, relative):
        relative = safe_path(relative)
        candidates = self._candidates(relative)
        if self.index.get(relative, {}).get('source') == 'baseline':
            candidates.reverse()
        for path in candidates:
            if path.is_file():
                return path
        raise FileNotFoundError(relative)

    def _record(self, relative, path, known=None):
        data = known or fingerprint(path)
        record = {**data, 'source': 'baseline' if path.is_relative_to(self.baseline) else 'files'}
        with self.lock:
            self.index[relative] = record
        return record

    def _matches(self, relative, sha):
        record = self.index.get(relative)
        if record and record.get('git_sha') == sha:
            base = self.baseline if record.get('source') == 'baseline' else self.root / 'files'
            path = self._path(base, relative)
            if path.is_file() and path.stat().st_size == record.get('size') and path.stat().st_mtime_ns == record.get('mtime_ns'):
                return True
        for path in self._candidates(relative):
            if path.is_file():
                actual = fingerprint(path)
                if actual['git_sha'] == sha:
                    self._record(relative, path, actual)
                    return True
        return False

    def _save(self):
        with self.save_lock:
            with self.lock:
                snapshot = {'version': 1, 'repository': REPOSITORY, 'files': dict(self.index),
                            'entries': dict(self.entry_meta), 'last_success': self.last_success}
            write_json(self.root / 'index.json', snapshot)

    def status(self):
        with self.lock:
            result = dict(self.state)
            now = time.monotonic()
            while len(self.samples) > 1 and self.samples[1][0] < now - 3:
                self.samples.popleft()
            if result['status'] == 'downloading' and self.samples:
                first_time, first_bytes = self.samples[0]
                result['speed_bps'] = max(0, (result['downloaded_bytes'] - first_bytes) / max(.001, now - first_time))
                covered = result.get('verified_bytes', 0) + sum(self.inflight.values())
                result['progress'] = min(99.9, 100 * covered / max(1, result['total_bytes']))
            else:
                result['speed_bps'] = result.get('average_speed_bps', 0)
            return result

    def start(self, kind='all', automatic=False):
        if kind not in (*KINDS, 'all'):
            raise ValueError('未知图库类型')
        with self.lock:
            if self.state['status'] in ACTIVE:
                return self.status()
            if automatic and self.last_success > time.time() - 6 * 3600:
                return self.status()
            self.state = {'id': uuid.uuid4().hex, 'status': 'checking', 'kind': kind, 'progress': 0,
                          'downloaded_bytes': 0, 'total_bytes': 0, 'verified_bytes': 0, 'completed_files': 0,
                          'total_files': 0, 'downloaded_files': 0, 'message': '核验本地图库', 'error': '', 'automatic': automatic}
            self.samples.clear()
            self.inflight.clear()
            self.thread = Thread(target=self._run, args=(kind,), daemon=True, name='pose-gallery-sync')
            self.thread.start()
            return self.status()

    def _seed(self):
        total = len(self.baseline_files)
        for number, (relative, expected) in enumerate(self.baseline_files.items(), 1):
            path = self._path(self.baseline, relative)
            previous = self.index.get(relative)
            if path.is_file() and not (previous and previous.get('source') == 'files'):
                stat = path.stat()
                actual = previous if previous and previous.get('size') == stat.st_size and previous.get('mtime_ns') == stat.st_mtime_ns else fingerprint(path)
                if actual.get('sha256') == expected.get('sha256'):
                    cached = self._path(self.root / 'files', relative)
                    cached.parent.mkdir(parents=True, exist_ok=True)
                    if not cached.exists():
                        try:
                            os.link(path, cached)
                        except OSError:
                            if shutil.disk_usage(self.root).free < path.stat().st_size + 64*1024*1024:
                                raise RuntimeError('本地磁盘空间不足，已有安装图库仍可使用')
                            temporary=cached.with_name(cached.name+'.seed-tmp')
                            try:
                                shutil.copy2(path, temporary)
                                temporary.replace(cached)
                            finally:
                                temporary.unlink(missing_ok=True)
                    self._record(relative, cached, actual if cached.stat().st_mtime_ns == actual.get('mtime_ns') and cached.stat().st_size == actual.get('size') else None)
            if number % 100 == 0 or number == total:
                with self.lock:
                    self.state.update(progress=round(100 * number / max(1, total), 1), checked_files=number,
                                      message=f'核验本地图库 {number}/{total}')
        for kind in KINDS:
            key = 'data/' + kind + '-zh.json'
            if key not in self.baseline_files:
                continue
            try:
                rows = json.loads(self._path(self.baseline, key).read_text(encoding='utf-8'))
                for number, row in enumerate(rows):
                    identity = kind + ':' + str(row['id'])
                    if identity not in self.entry_meta:
                        paths = self._paths(row, kind, self.index)
                        self.entry_meta[identity] = {'fingerprint': self._entry_fingerprint(row, paths, self.index), 'updated_at': 0, 'order': number}
            except (OSError, ValueError, KeyError, TypeError):
                continue
        self._save()

    @staticmethod
    def _paths(row, kind, tree):
        paths = {safe_path(value) for value in row.values() if isinstance(value, str) and value.startswith(('img/', 'thumbs/'))}
        if kind == 'pose':
            for value in tuple(paths):
                path = PurePosixPath(value)
                depth = path.parts[0] + '/depth/' + str(PurePosixPath(*path.parts[1:]).with_suffix('.webp'))
                if depth in tree:
                    paths.add(depth)
        return sorted(paths)

    @staticmethod
    def _entry_fingerprint(row, paths, tree):
        value = [row, [(path, tree.get(path, {}).get('sha') or tree.get(path, {}).get('git_sha')) for path in paths]]
        return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()

    def _catalog(self, kind, tree, commit):
        relative = 'data/' + kind + '-zh.json'
        expected = tree.get(relative)
        if not expected:
            raise ValueError('上游缺少目录：' + kind)
        if expected['size'] > 20 * 1024 * 1024:
            raise ValueError('上游目录过大')
        if self._matches(relative, expected['sha']):
            raw = self.resolve(relative).read_bytes()
        else:
            with self.client_factory() as client:
                response = client.get(f'https://raw.githubusercontent.com/{REPOSITORY}/{commit}/{relative}')
                response.raise_for_status()
                raw = response.content
            if len(raw) > 20 * 1024 * 1024 or hashlib.sha1(f'blob {len(raw)}\0'.encode() + raw).hexdigest() != expected['sha']:
                raise ValueError('上游目录校验失败')
            target = self._path(self.root / 'files', relative)
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_suffix(target.suffix + '.tmp')
            temporary.write_bytes(raw)
            temporary.replace(target)
            self._record(relative, target)
        rows = json.loads(raw)
        if not isinstance(rows, list) or len(rows) > 50000 or any(not isinstance(row, dict) or not row.get('id') for row in rows):
            raise ValueError('上游目录结构无效')
        if len({str(row['id']) for row in rows}) != len(rows):
            raise ValueError('上游目录存在重复编号')
        return rows

    def _download(self, relative, expected, commit):
        target = self._path(self.root / 'files', relative)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name(target.name + '.download')
        error = None
        for attempt in range(3):
            with self.lock:
                self.inflight[relative] = 0
            try:
                digest = hashlib.sha1(f"blob {expected['size']}\0".encode())
                received = 0
                with self.client_factory() as client, client.stream('GET', f'https://raw.githubusercontent.com/{REPOSITORY}/{commit}/{quote(relative, safe="/")}') as response:
                    response.raise_for_status()
                    with temporary.open('wb') as stream:
                        for chunk in response.iter_bytes(64 * 1024):
                            received += len(chunk)
                            if received > min(64 * 1024 * 1024, expected['size']):
                                raise ValueError('上游文件长度不符')
                            stream.write(chunk)
                            digest.update(chunk)
                            with self.lock:
                                self.inflight[relative] = received
                                self.state['downloaded_bytes'] += len(chunk)
                                self.samples.append((time.monotonic(), self.state['downloaded_bytes']))
                if received != expected['size'] or digest.hexdigest() != expected['sha']:
                    raise ValueError('上游图片校验失败')
                temporary.replace(target)
                self._record(relative, target)
                with self.lock:
                    self.inflight.pop(relative, None)
                    self.state['verified_bytes'] += received
                    self.state['completed_files'] += 1
                    self.state['downloaded_files'] += 1
                return
            except Exception as exc:
                error = exc
                temporary.unlink(missing_ok=True)
                if attempt < 2:
                    time.sleep(attempt + 1)
        with self.lock:
            self.inflight.pop(relative, None)
        raise RuntimeError(f'{relative}: {type(error).__name__}') from error

    def _publish(self, kind, rows, tree, stamp):
        ready = []
        previous_rows = {str(row['id']): row for row in self.catalog(kind)}
        for number, row in enumerate(rows):
            paths = self._paths(row, kind, tree)
            if not paths or any(path not in tree or not self._matches(path, tree[path]['sha']) for path in paths):
                previous = previous_rows.get(str(row['id']))
                if previous:
                    fallback = dict(previous)
                    fallback.setdefault('_gallery_updated_at', 0)
                    fallback.setdefault('_gallery_order', number)
                    ready.append(fallback)
                continue
            identity = kind + ':' + str(row['id'])
            digest = self._entry_fingerprint(row, paths, tree)
            previous = self.entry_meta.get(identity, {})
            updated = previous.get('updated_at', 0) if previous.get('fingerprint') == digest else stamp
            self.entry_meta[identity] = {'fingerprint': digest, 'updated_at': updated, 'order': number}
            ready.append({**row, '_gallery_updated_at': updated, '_gallery_order': number})
        ready.sort(key=lambda row: (-row['_gallery_updated_at'], row['_gallery_order']))
        write_json(self.root / 'catalogs' / (kind + '.json'), ready)
        return len(ready)

    def _run(self, kind):
        try:
            self._seed()
            if self.snapshot_manifest:
                from .pose_gallery_snapshot import install_snapshot
                if install_snapshot(self, kind):
                    write_json(self.root / 'last-sync.json', self.status())
                    return
            with self.lock:
                self.state.update(message='检查上游更新', progress=0)
            with self.client_factory() as client:
                response = client.get(f'https://api.github.com/repos/{REPOSITORY}/git/trees/main?recursive=1')
                response.raise_for_status()
                listing = response.json()
            if listing.get('truncated') or not listing.get('sha'):
                raise ValueError('上游文件清单不完整')
            tree = {}
            for item in listing.get('tree', []):
                if item.get('type') == 'blob' and (item.get('path', '').startswith(('img/', 'thumbs/', 'data/')) or item.get('path') == 'LICENSE'):
                    relative = safe_path(item['path'])
                    tree[relative] = {'sha': item['sha'], 'size': int(item.get('size', 0))}
            kinds = KINDS if kind == 'all' else (kind,)
            catalogs = {key: self._catalog(key, tree, listing['sha']) for key in kinds}
            required = {path for key, rows in catalogs.items() for row in rows for path in self._paths(row, key, tree)}
            required.add('LICENSE')
            if any(path not in tree or tree[path]['size'] > 64 * 1024 * 1024 for path in required):
                raise ValueError('上游图片清单无效')
            pending = sorted(path for path in required if not self._matches(path, tree[path]['sha']))
            total = sum(tree[path]['size'] for path in pending)
            if total + 256 * 1024 * 1024 > shutil.disk_usage(self.root).free:
                raise RuntimeError('本地磁盘空间不足，请释放空间后重试')
            self.download_started = time.monotonic()
            with self.lock:
                self.state.update(status='downloading', message='下载新增或变更资源', progress=0, total_files=len(pending), total_bytes=total,
                                  skipped_files=len(required) - len(pending), commit=listing['sha'])
                self.samples.append((self.download_started, 0))
            failures = []
            with ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix='gallery-file') as executor:
                futures = {executor.submit(self._download, path, tree[path], listing['sha']): path for path in pending}
                for future in as_completed(futures):
                    try:
                        future.result()
                    except Exception as exc:
                        failures.append(str(exc))
                    if time.monotonic() - self.last_checkpoint > 2:
                        self._save()
                        self.last_checkpoint = time.monotonic()
            with self.lock:
                self.state.update(status='publishing',progress=min(99.9,100*self.state['verified_bytes']/max(1,total)) if total else 99.9,
                                  message='下载完成，整理离线目录',
                                  average_speed_bps=self.state['downloaded_bytes']/max(.001,time.monotonic()-self.download_started))
            counts = {key: self._publish(key, rows, tree, time.time()) for key, rows in catalogs.items()}
            if not failures:
                self.last_success = time.time() if kind == 'all' else self.last_success
            self._save()
            with self.lock:
                self.state.update(status='failed' if failures else 'succeeded', progress=100 if not failures else self.status()['progress'],
                                  counts=counts, finished_at=time.time(),
                                  message=f'{len(failures)} 个文件未完成，可再次同步继续' if failures else ('已是最新，无需重复下载图片' if not pending else '同步完成，已更新本地图库'),
                                  error='；'.join(failures[:3]))
        except Exception as exc:
            with self.lock:
                self.state.update(status='failed', message='同步未完成，已有本地图库仍可离线使用', error=f'{type(exc).__name__}: {str(exc)[:220]}')
            self._save()
        write_json(self.root / 'last-sync.json', self.status())

    def catalog(self, kind):
        if kind not in KINDS:
            raise ValueError('未知图库类型')
        path = self.root / 'catalogs' / (kind + '.json')
        if not path.is_file():
            path = self._path(self.baseline, 'data/' + kind + '-zh.json')
        try:
            rows = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            rows = []
        return rows


class GallerySyncRequest(BaseModel):
    kind: str = Field(default='all', pattern='^(all|portrait|costume|pose)$')
    automatic: bool = False


def register_pose_gallery_cache(app, ctx):
    paths = ctx['APP_PATHS']
    manifest_path = Path(__file__).with_name('pose_gallery_manifest.json')
    snapshot = json.loads(manifest_path.read_text(encoding='utf-8')) if manifest_path.is_file() else None
    manager = GalleryCache(paths.data_root / 'reference-gallery/ai-pose-gallery', paths.web_root / 'assets/pose-gallery/library', snapshot_manifest=snapshot)
    app.state.pose_gallery_cache = manager
    from .pose_gallery_sources import register_sources
    register_sources(app, manager)
    from .pose_gallery_pixai import register_pixai
    register_pixai(app, ctx)

    @app.get('/api/pose-gallery/catalog/{kind}')
    def catalog(kind: str):
        try:
            return manager.catalog(kind)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.get('/api/pose-gallery/files/{relative:path}')
    def file(relative: str):
        try:
            return FileResponse(manager.resolve(relative), headers={'Cache-Control': 'private, no-cache'})
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(404, '本地图库文件不存在') from exc

    @app.get('/api/pose-gallery/sync')
    def status():
        return manager.status()

    @app.post('/api/pose-gallery/sync')
    def sync(payload: GallerySyncRequest):
        return manager.start(payload.kind, payload.automatic)

    return manager
