"""构建时复制核心界面并检查按需资源合同；保留源码及用户已下载资源。"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]


def copy_web(source, target):
    source = Path(source).resolve()
    def ignore(folder, names):
        relative = Path(folder).resolve().relative_to(source).as_posix()
        if relative == 'tutorial':
            return [name for name in names if name == 'shiyin-tutorial.zip']
        if relative == 'tutorial/assets':
            return ['videos'] if 'videos' in names else []
        if relative == 'assets/pose-gallery':
            return ['library'] if 'library' in names else []
        return [name for name in names if name in {'prototypes', '__pycache__'}]
    shutil.copytree(source, target, ignore=ignore)


def validate(backend, require_published=False):
    forbidden = [path for path in Path(backend).rglob('*.exe') if path.name in {'person-depth-worker-512.exe', 'cpu.exe', 'cuda126.exe', 'cuda128.exe'}]
    if forbidden:
        raise ValueError('核心后端不得内置按需worker：' + str(forbidden[0]))
    for name in ('pose_gallery_manifest.json', 'optional_workers_manifest.json', 'tutorial_manifest.json'):
        path = Path(backend) / '_internal/canvas_core' / name
        source = ROOT / 'canvas_core' / name
        if not path.is_file() or path.read_bytes() != source.read_bytes():
            raise ValueError('按需资源清单缺失或与源码不一致：' + name)
    if require_published:
        for name in ('pose_gallery_manifest.json', 'optional_workers_manifest.json', 'tutorial_manifest.json'):
            raw = (ROOT / 'canvas_core' / name).read_bytes()
            manifest = json.loads(raw)
            version = manifest['version']
            if not isinstance(version, str) or not version.replace('-', '').isalnum():
                raise ValueError('按需组件版本无效')
            published = ROOT / 'dist/optional-assets' / version / 'publication.json'
            report = json.loads(published.read_text(encoding='utf-8'))
            verified = {item['sha256'] for item in report['files'] if item['anonymous_verified']}
            if hashlib.sha256(raw).hexdigest() not in verified:
                raise ValueError('按需清单尚未在魔搭完整回读验证：' + name)
            for entry in manifest.get('packages', manifest.get('workers', manifest.get('files', {}))).values():
                if entry['sha256'] not in verified:
                    raise ValueError('按需资源尚未在魔搭完整回读验证')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--web-source', type=Path)
    parser.add_argument('--web-target', type=Path)
    parser.add_argument('--backend', type=Path)
    parser.add_argument('--require-published', action='store_true')
    args = parser.parse_args()
    if args.web_source:
        copy_web(args.web_source, args.web_target)
    if args.backend:
        validate(args.backend, args.require_published)
