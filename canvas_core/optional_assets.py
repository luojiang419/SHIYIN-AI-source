"""仅按内置摘要下载公开组件，断点续传、校验和原子发布，不改用户数据。"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import shutil
import threading
from urllib.parse import urlparse

import httpx

_locks_guard = threading.Lock()
_locks: dict[str, threading.Lock] = {}


def sha256_file(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def verified(path, entry):
    path = Path(path)
    return path.is_file() and path.stat().st_size == entry['size'] and sha256_file(path) == entry['sha256']


def download_asset(entry, target, *, progress=None, client_factory=None):
    target = Path(target)
    size = int(entry['size'])
    if size <= 0 or not re.fullmatch(r'[0-9a-f]{64}', str(entry['sha256'])):
        raise ValueError('组件摘要无效')
    parsed = urlparse(entry['url'])
    if parsed.scheme != 'https' or parsed.hostname != 'modelscope.cn' or parsed.username or parsed.password:
        raise ValueError('组件下载地址无效')
    with _locks_guard:
        lock = _locks.setdefault(str(target.resolve()), threading.Lock())
    with lock:
        if verified(target, entry):
            if progress:
                progress(size, size)
            return target
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(target.name + '.download')
        if partial.exists() and partial.stat().st_size > size:
            partial.unlink()
        # 下载完但发布前退出，优先直接校验并复用。
        if verified(partial, entry):
            os.replace(partial, target)
            return target
        offset = partial.stat().st_size if partial.is_file() else 0
        if shutil.disk_usage(target.parent).free < size - offset + 64 * 1024 * 1024:
            raise RuntimeError('磁盘空间不足，无法下载按需组件')
        client_factory = client_factory or (lambda: httpx.Client(timeout=httpx.Timeout(120, connect=20), follow_redirects=True))
        with client_factory() as client:
            # 损坏的完整临时文件不能作为Range起点。
            if offset == size:
                partial.unlink()
                offset = 0
            headers = {'Range': f'bytes={offset}-', 'Accept-Encoding': 'identity'} if offset else {'Accept-Encoding': 'identity'}
            with client.stream('GET', entry['url'], headers=headers) as response:
                response.raise_for_status()
                if response.status_code == 206:
                    if not response.headers.get('Content-Range', '').startswith(f'bytes {offset}-'):
                        raise ValueError('组件断点响应无效')
                elif response.status_code == 200:
                    offset = 0
                else:
                    raise ValueError('组件下载响应无效')
                received = offset
                if progress:
                    progress(received, size)
                with partial.open('ab' if offset else 'wb') as stream:
                    for chunk in response.iter_bytes(256 * 1024):
                        received += len(chunk)
                        if received > size:
                            raise ValueError('组件长度超出清单')
                        stream.write(chunk)
                        if progress:
                            progress(received, size)
        if not verified(partial, entry):
            # 不完整文件保留供重试；完整但摘要错误的文件必须丢弃。
            if partial.stat().st_size >= size:
                partial.unlink()
            raise ValueError('组件下载长度或SHA-256校验失败，可再次使用以重试')
        os.replace(partial, target)
        return target


def worker_asset(name, target):
    import json
    manifest = json.loads(Path(__file__).with_name('optional_workers_manifest.json').read_text(encoding='utf-8'))
    entry = manifest['workers'][name]
    return download_asset(entry, target)
