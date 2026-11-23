"""隔离空数据启动精简后端，验证魔搭自动下载、图片和离线复用；不调用模型API。"""
from __future__ import annotations

import argparse
import io
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import time
import uuid

from PIL import Image
import requests

ROOT = Path(__file__).resolve().parents[1]


def main(stage, report):
    workspace = ROOT / '.build' / ('optional-assets-smoke-' + uuid.uuid4().hex[:8])
    data = workspace / 'data'
    workspace.mkdir(parents=True)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    token = secrets.token_hex(32)
    base = f'http://127.0.0.1:{port}'
    command = [str(stage / 'app/backend/canvas-backend/canvas-backend.exe'), '--host', '127.0.0.1',
               '--port', str(port), '--data-dir', str(data), '--app-root', str(stage / 'app'),
               '--portable-root', str(workspace), '--runtime-mode', 'server', '--desktop-token', token,
               '--parent-pid', str(os.getpid())]
    env = os.environ.copy()
    env.update(CANVAS_DWPOSE_AUTO_DOWNLOAD='0', CANVAS_DEPTH_AUTO_DOWNLOAD='0')
    session = requests.Session()
    session.trust_env = False
    process = None
    counts, images, stages = {}, [], []
    identity = {'account': 'optionalassetsvalidation', 'password': secrets.token_urlsafe(24)}

    def start(offline=False):
        nonlocal process
        environment = {**env}
        if offline:
            environment.update(HTTP_PROXY='http://127.0.0.1:1', HTTPS_PROXY='http://127.0.0.1:1', NO_PROXY='127.0.0.1,localhost')
        with (workspace / ('offline.log' if offline else 'online.log')).open('wb') as log:
            process = subprocess.Popen(command, cwd=workspace, env=environment, stdout=log, stderr=log,
                                       creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        for _ in range(150):
            if process.poll() is not None:
                raise RuntimeError('精简后端启动失败，详见验证日志')
            try:
                if session.get(base + '/api/health', timeout=1).status_code == 200:
                    break
            except requests.RequestException:
                pass
            time.sleep(.2)
        else:
            raise RuntimeError('精简后端健康超时')
        result = session.post(base + '/api/account/' + ('login' if offline else 'register'), json=identity, timeout=10)
        result.raise_for_status()

    def stop():
        if process and process.poll() is None:
            try:
                session.post(base + '/api/runtime/shutdown', headers={'x-desktop-token': token}, timeout=5)
            except requests.RequestException:
                pass
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=10)

    def inspect():
        for kind in ('portrait', 'costume', 'pose'):
            response = session.get(base + '/api/pose-gallery/catalog/' + kind, timeout=10)
            response.raise_for_status()
            rows = response.json()
            counts[kind] = len(rows)
            assert len(rows) == {'portrait': 1499, 'costume': 1407, 'pose': 1439}[kind]
            for row in rows[:4]:
                image = session.get(base + '/api/pose-gallery/files/' + row['缩略图'], timeout=10)
                image.raise_for_status()
                with Image.open(io.BytesIO(image.content)) as decoded:
                    decoded.verify()
                images.append(kind)

    try:
        assert not (stage / 'app/web/assets/pose-gallery/library').exists()
        start()
        for kind in ('portrait', 'costume', 'pose'):
            assert session.get(base + '/api/pose-gallery/catalog/' + kind, timeout=10).json() == []
        session.post(base + '/api/pose-gallery/sync', json={'kind': 'all', 'automatic': True}, timeout=10).raise_for_status()
        deadline, last_notice = time.monotonic() + 900, 0
        while time.monotonic() < deadline:
            status = session.get(base + '/api/pose-gallery/sync', timeout=10).json()
            stages.append(status['status'])
            if status['status'] == 'failed':
                raise RuntimeError(status['error'])
            if status['status'] == 'succeeded':
                break
            if time.monotonic() - last_notice > 15:
                print(status['status'], round(status['progress'], 1), status.get('completed_files'), flush=True)
                last_notice = time.monotonic()
            time.sleep(.5)
        else:
            raise RuntimeError('首次图库下载超时')
        inspect()
        stop()
        start(offline=True)
        inspect()
        skipped = session.post(base + '/api/pose-gallery/sync', json={'kind': 'all', 'automatic': True}, timeout=10).json()
        assert skipped['status'] == 'idle', '6小时内不应重复联网'
        result = {'passed': True, 'data_root': str(data), 'empty_install': True, 'catalog_counts': counts,
                  'decoded_images_online_offline': len(images), 'offline_restart': True, 'no_repeat_download': True,
                  'downloaded_packages': status['downloaded_files'], 'progress': status['progress'],
                  'phases': sorted(set(stages)), 'model_api_requests': 0}
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(result, ensure_ascii=False), flush=True)
    finally:
        stop()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    main(args.stage.resolve(), args.report)
