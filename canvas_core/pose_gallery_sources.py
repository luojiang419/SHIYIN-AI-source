"""固定上游扩展服装目录与按需图片缓存，保留已有基础图库和用户素材。"""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
from threading import RLock
from urllib.parse import quote, urlsplit

import httpx
from fastapi import HTTPException
from fastapi.responses import FileResponse
from PIL import Image

REVISION = 'ec7a81e11fd599406ad60796be70ac693e5b6340'
RAW = f'https://raw.githubusercontent.com/anhao/ai-pose-gallery-zh/{REVISION}/'
SOURCES = {
    'shisei': ('costume-shisei-zh.json', '6e11e9355cb88e8ee29752502e938ead8d19665ada2f1b1b20fedf24342ec0ac', 57),
    'gia-anime': ('costume-gia-anime-zh.json', '9a234c57fc71b07daea5bbd40137ead68bbf7aa5faeca4a1c73c981cd2360914', 1320),
    'charadb': ('costume-anime-zh.json', '841703b3eee3bbb923e4f12e6a5b4a883611f068e5a85dcc1aaeb943bd453c7c', 440),
}
HOSTS = {'raw.githubusercontent.com', 'ai-costume-anime-gallery.pages.dev', 'charadb-2fi.pages.dev'}
PREFIX = '/api/pose-gallery/extended/files/'


class CostumeSources:
    def __init__(self, root, client_factory=None):
        self.root = Path(root) / 'extended' / REVISION
        self.client_factory = client_factory or (lambda: httpx.Client(timeout=25, follow_redirects=False))
        self.lock, self.rows, self.file_locks = RLock(), {}, {}

    def _fetch(self, url, limit):
        parsed = urlsplit(url)
        if parsed.scheme != 'https' or parsed.hostname not in HOSTS or parsed.username or parsed.password or parsed.port not in (None, 443):
            raise ValueError('参考来源地址无效')
        chunks, size = [], 0
        with self.client_factory() as client, client.stream('GET', url) as response:
            response.raise_for_status()
            for chunk in response.iter_bytes(64 * 1024):
                size += len(chunk)
                if size > limit:
                    raise ValueError('参考文件超过大小限制')
                chunks.append(chunk)
        return b''.join(chunks)

    def catalog(self, source):
        if source not in SOURCES:
            raise ValueError('未知服装来源')
        with self.lock:
            if source in self.rows:
                return self.rows[source]
            name, digest, count = SOURCES[source]
            path = self.root / name
            raw = path.read_bytes() if path.is_file() else b''
            if hashlib.sha256(raw).hexdigest() != digest:
                raw = self._fetch(RAW + 'data/' + name, 4 * 1024 * 1024)
                if hashlib.sha256(raw).hexdigest() != digest:
                    raise ValueError('扩展服装目录校验失败')
                path.parent.mkdir(parents=True, exist_ok=True)
                temporary = path.with_suffix('.tmp')
                temporary.write_bytes(raw)
                temporary.replace(path)
            rows = json.loads(raw)
            if not isinstance(rows, list) or len(rows) != count:
                raise ValueError('扩展服装目录结构无效')
            self.rows[source] = rows
            return rows

    @staticmethod
    def _image_url(value):
        if value.startswith(('img/costumes/shisei/', 'thumbs/costumes/shisei/')) and '..' not in value:
            return RAW + value
        return value

    def public_catalog(self, source):
        def view(row, identity, view_id):
            result = dict(row)
            for key, size in [('原图', 'original'), ('预览图', 'preview'), ('缩略图', 'thumb')]:
                if row.get(key):
                    result[key] = PREFIX + '/'.join(quote(x, safe='') for x in (source, identity, view_id, size))
            return result
        result = []
        for row in self.catalog(source):
            item = view(row, row['id'], row.get('selectedView', 'front'))
            item['views'] = [view(v, row['id'], v['id']) for v in row.get('views', [])]
            item['collection'] = 'costume'
            result.append(item)
        return result

    def image(self, source, identity, view_id, size):
        key = {'original': '原图', 'preview': '预览图', 'thumb': '缩略图'}.get(size)
        if not key:
            raise ValueError('未知参考尺寸')
        row = next((r for r in self.catalog(source) if r['id'] == identity), None)
        if row is None:
            raise ValueError('服装不存在')
        if row.get('views'):
            row = next((v for v in row['views'] if v['id'] == view_id), None)
            if row is None:
                raise ValueError('服装视角不存在')
        elif view_id != 'front':
            raise ValueError('服装视角不存在')
        address = self._image_url(row[key])
        digest = hashlib.sha256(address.encode()).hexdigest()
        with self.lock:
            lock = self.file_locks.setdefault(digest, RLock())
        with lock:
            path = self.root / 'images' / (digest + '.image')
            if path.is_file():
                return path
            raw = self._fetch(address, 32 * 1024 * 1024)
            with Image.open(io.BytesIO(raw)) as image:
                image.verify()
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_suffix('.tmp')
            temporary.write_bytes(raw)
            temporary.replace(path)
            return path


def register_sources(app, manager):
    sources = CostumeSources(manager.root)
    app.state.pose_gallery_sources = sources

    @app.get('/api/pose-gallery/extended/catalog/{source}')
    def catalog(source: str):
        try:
            return sources.public_catalog(source)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except (httpx.HTTPError, OSError) as exc:
            raise HTTPException(503, '扩展服装暂时无法加载，可重试；已有本地图库保持可用') from exc

    @app.get('/api/pose-gallery/extended/files/{source}/{identity}/{view_id}/{size}')
    def image(source: str, identity: str, view_id: str, size: str):
        try:
            path = sources.image(source, identity, view_id, size)
            with Image.open(path) as picture:
                mime = Image.MIME.get(picture.format, 'application/octet-stream')
            return FileResponse(path, media_type=mime,
                                headers={'Cache-Control': 'private, max-age=31536000, immutable'})
        except (ValueError, OSError, httpx.HTTPError) as exc:
            raise HTTPException(404, '参考图片未能加载，请重试或上传本地图片') from exc
