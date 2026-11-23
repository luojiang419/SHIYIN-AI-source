"""教程媒体按版本下载到共享 data；现有安装媒体优先保留。"""
import json
from pathlib import Path
from threading import Lock, Thread

from fastapi import HTTPException
from fastapi.responses import FileResponse

from canvas_core.optional_assets import download_asset, verified


class TutorialAssets:
    def __init__(self, root, web, manifest=None):
        self.manifest = manifest or json.loads(Path(__file__).with_name('tutorial_manifest.json').read_text(encoding='utf-8'))
        self.root = Path(root) / 'tutorial-assets' / self.manifest['version']
        self.web = Path(web) / 'tutorial'
        self.lock = Lock()
        self.states = {}
        self.validated = {}

    def match(self, path):
        relative = path.replace(chr(92), '/')
        name = relative[len('tutorial/'):] if relative.startswith('tutorial/') else ''
        return name if name in self.manifest['files'] else None

    def entry(self, name):
        if name not in self.manifest['files'] or '..' in name.split('/') or '\\' in name or name.startswith('/'):
            raise HTTPException(404, '未知教程资源')
        return self.manifest['files'][name]

    def local(self, name):
        entry = self.entry(name)
        for path in (self.web / name, self.root / name):
            if not path.is_file():
                continue
            stat = path.stat()
            fingerprint = (stat.st_size, stat.st_mtime_ns)
            if self.validated.get(path) == fingerprint or verified(path, entry):
                self.validated[path] = fingerprint
                return path

    def prepare(self, name):
        entry = self.entry(name)
        with self.lock:
            state = self.states.get(name)
            if state and state['status'] in ('downloading', 'ready'):
                if state['status'] != 'ready' or self.local(name):
                    return dict(state)
            if self.local(name):
                self.states[name] = dict(status='ready', received=entry['size'], total=entry['size'])
            else:
                self.states[name] = dict(status='downloading', received=0, total=entry['size'])
                Thread(target=self._download, args=(name, entry), daemon=True).start()
            return dict(self.states[name])

    def _download(self, name, entry):
        def progress(received, total):
            with self.lock:
                self.states[name].update(received=received, total=total)
        try:
            download_asset(entry, self.root / name, progress=progress)
            with self.lock:
                self.states[name]['status'] = 'ready'
        except Exception:
            with self.lock:
                self.states[name].update(status='error', error='教程下载失败，请检查网络后重试')

    def response(self, name):
        path = self.local(name)
        if not path:
            raise HTTPException(503, '教程尚未下载完成，请返回课程重试', headers={'Retry-After': '3'})
        return FileResponse(path, filename=path.name if path.suffix == '.zip' else None)


def register_tutorial_assets(app, manager):
    @app.get('/api/tutorial-assets/prepare')
    def prepare_tutorial(file: str):
        return manager.prepare(file)


def register_tutorial_overlay(app, namespace):
    """本机安装增量：保留现有主模块，仅接入教程路由与静态媒体。"""
    import asyncio
    manager = TutorialAssets(namespace['APP_PATHS'].data_root, namespace['STATIC_DIR'])
    register_tutorial_assets(app, manager)
    cls = namespace['VersionedStaticFiles']
    previous = cls.get_response
    async def get_response(self, path, scope):
        if name := manager.match(path):
            return await asyncio.to_thread(manager.response, name)
        return await previous(self, path, scope)
    cls.get_response = get_response
