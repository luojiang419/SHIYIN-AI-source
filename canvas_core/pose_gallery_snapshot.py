"""从固定魔搭快照首用补齐图库，完成后仍由GalleryCache统一离线提供。"""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import time
import zipfile

from .optional_assets import download_asset


def install_snapshot(manager, kind):
    from .pose_gallery_cache import KINDS, safe_path, fingerprint
    manifest = manager.snapshot_manifest
    kinds = KINDS if kind == 'all' else (kind,)
    missing = [key for key in kinds if not manager.catalog(key)]
    if not missing:
        return False
    started = time.monotonic()
    total_bytes = sum(manifest['packages'][key]['size'] for key in missing)
    completed_bytes = 0
    with manager.lock:
        manager.state.update(status='downloading', message='首次使用，从魔搭补齐参考图库', total_bytes=total_bytes,
                             total_files=len(missing), completed_files=0, downloaded_files=0, downloaded_bytes=0, snapshot=True)
    for number, key in enumerate(missing):
        entry = manifest['packages'][key]
        archive = manager.root / 'downloads' / f'{key}-{entry["sha256"][:16]}.zip'

        def progress(received, _total):
            covered = completed_bytes + received
            elapsed = max(.001, time.monotonic() - started)
            with manager.lock:
                manager.state.update(downloaded_bytes=covered, verified_bytes=covered, progress=min(99.9, covered * 100 / total_bytes),
                                     average_speed_bps=covered / elapsed, message=f'从魔搭下载{dict(portrait="人物", costume="服装", pose="姿势")[key]}图库')
                manager.samples.append((time.monotonic(), covered))

        download_asset(entry, archive, progress=progress, client_factory=manager.snapshot_client_factory)
        if shutil.disk_usage(manager.root).free < entry['unpacked_size'] + 64 * 1024 * 1024:
            raise RuntimeError('磁盘空间不足，无法解压参考图库；下载包已保留')
        with manager.lock:
            manager.state.update(status='publishing', message='下载已校验，整理本地参考图库')
        with zipfile.ZipFile(archive) as bundle:
            infos = bundle.infolist()
            names = [info.filename for info in infos]
            if len(infos) != entry['files'] or len(set(names)) != len(names) or sum(i.file_size for i in infos) != entry['unpacked_size']:
                raise ValueError('图库包文件清单不匹配')
            for info in infos:
                safe_path(info.filename)
                if info.file_size > 64 * 1024 * 1024 or info.is_dir():
                    raise ValueError('图库文件结构无效')
            rows = json.loads(bundle.read(f'data/{key}-zh.json'))
            if not isinstance(rows, list) or len(rows) != entry['entries']:
                raise ValueError('图库目录条目不匹配')
            tree = {}
            for info in infos:
                target = manager._path(manager.root / 'files', info.filename)
                # 包整体已由内置SHA确认；逐文件原子写入，失败不破坏已有图片。
                target.parent.mkdir(parents=True, exist_ok=True)
                temporary = target.with_name(target.name + '.snapshot-tmp')
                try:
                    with bundle.open(info) as source, temporary.open('wb') as output:
                        shutil.copyfileobj(source, output, length=256 * 1024)
                    actual = fingerprint(temporary)
                    os.replace(temporary, target)
                    manager._record(info.filename, target, actual)
                    tree[info.filename] = {'sha': actual['git_sha'], 'size': actual['size']}
                finally:
                    temporary.unlink(missing_ok=True)
            manager._publish(key, rows, tree, 0)
        completed_bytes += entry['size']
        manager._save()
        archive.unlink(missing_ok=True)
        with manager.lock:
            manager.state.update(completed_files=number + 1, downloaded_files=number + 1, status='downloading')
    if kind == 'all':
        manager.last_success = time.time()
    with manager.lock:
        manager.state.update(status='succeeded', progress=100, message='参考图库已补齐，可离线使用',
                             counts={key: len(manager.catalog(key)) for key in kinds},
                             average_speed_bps=total_bytes / max(.001, time.monotonic() - started))
    manager._save()
    return True
