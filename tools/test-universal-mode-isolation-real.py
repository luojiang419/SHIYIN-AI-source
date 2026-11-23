"""只读复用异常任务素材和本机配置，在隔离服务真实验证模式隔离。"""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', default='D:/Program Files/SHIYIN AI/data')
    parser.add_argument('--task', default='ecommerce_725ec3d21e5a4157b3bb7785309bbcfa')
    parser.add_argument('--output', required=True)
    parser.add_argument('--port', type=int, default=8913)
    parser.add_argument('--rounds', type=int, default=2)
    parser.add_argument('--serve-only', action='store_true')
    args = parser.parse_args()
    installed, out = Path(args.data).resolve(), Path(args.output).resolve()
    out.mkdir(parents=True, exist_ok=True)
    runtime = ROOT / '.codex-tmp/universal-mode-isolation'
    runtime.mkdir(parents=True, exist_ok=True)
    os.environ.update(CANVAS_DATA_DIR=str(runtime), CANVAS_PORTABLE_ROOT=str(runtime.parent),
                      CANVAS_APP_ROOT=str(ROOT), CANVAS_DEPTH_AUTO_DOWNLOAD='0', CANVAS_DWPOSE_AUTO_DOWNLOAD='0',
                      CANVAS_RUNTIME_MODE='desktop', CANVAS_DESKTOP_TOKEN='universal-mode-isolation-check')
    from canvas_core.secrets import DpapiProtector
    with sqlite3.connect((installed / 'database/canvas.db').as_uri() + '?mode=ro', uri=True) as db:
        source = json.loads(db.execute('SELECT payload_json FROM tasks WHERE id=?', (args.task,)).fetchone()[0])
        providers = [json.loads(row[0]) for row in db.execute('SELECT payload_json FROM providers ORDER BY sort_order,id')]
        for p in providers:
            key = 'API_PROVIDER_' + p['id'].upper().replace('-', '_') + '_KEY'
            row = db.execute('SELECT encrypted_value FROM secret_values WHERE key=?', (key,)).fetchone()
            if row:
                os.environ[key] = DpapiProtector().unprotect(bytes(row[0]))
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        import main as app
        from canvas_core.depth_models import DepthModelManager
        from canvas_core.person_depth_components import PersonDepthComponentManager
        from canvas_core.person_depth_client import PersonDepthWorkerClient
        app.ADMIN_DATABASE.save_providers(providers)
        if app.ACCOUNT_STORE.needs_setup():
            app.ACCOUNT_STORE.register('ModeIsolationTest', 'ModeIsolationTest2026!', allow_admin_setup=True)
        app.DEPTH_MODEL_MANAGER = DepthModelManager(installed / 'system/models/depth')
        app.PERSON_DEPTH_COMPONENT_MANAGER = PersonDepthComponentManager(installed / 'system/components/person-depth')
        app.PERSON_DEPTH_WORKER = PersonDepthWorkerClient(app.PERSON_DEPTH_COMPONENT_MANAGER)
        snapshot = source.get('request') or source
        for index, ref in enumerate(snapshot['inputs'], 1):
            name = ref['url'].rsplit('/', 1)[-1]
            generated = '/output/' in ref['url']
            original = installed / ('media/generated' if generated else 'media/input') / name
            target = Path(app.OUTPUT_OUTPUT_DIR if generated else app.OUTPUT_INPUT_DIR) / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(original, target)
            shutil.copy2(original, out / f'reference-{index}{original.suffix}')
    def save(name, value):
        (out / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    save('source-task.json', source)
    import uvicorn
    import requests
    server = uvicorn.Server(uvicorn.Config(app.app, host='127.0.0.1', port=args.port, log_level='error'))
    if args.serve_only:
        server.run()
        return
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    session = requests.Session()
    base = f'http://127.0.0.1:{args.port}'
    for _ in range(300):
        if server.started:
            break
        time.sleep(.1)
    session.get(base + '/api/auth/bootstrap?token=universal-mode-isolation-check', allow_redirects=False).raise_for_status()
    session.post(base + '/api/account/login', json={'account': 'ModeIsolationTest', 'password': 'ModeIsolationTest2026!'}, timeout=30).raise_for_status()
    results = []
    try:
        for number in range(1, args.rounds + 1):
            report_name = f'round-{number}-task.json'
            if (out / report_name).exists():
                raise ValueError('实测结果已存在，请另设输出目录，避免重复计费')
            # 第一轮直接重放污染参数，验证后端；第二轮使用页面清理后的参数。
            options = dict(snapshot['options']) if number == 1 else {'generation_style': 'standard_product', 'instruction': ''}
            payload = {k: snapshot[k] for k in ('operation', 'inputs', 'aspect_ratio', 'resolution', 'quality', 'count')}
            payload.update(mode='standard', provider_id=source['provider_id'], model=source['model'], options=options)
            save(f'round-{number}-request.json', payload)
            response = session.post(base + '/api/ecommerce/tasks', json=payload, timeout=120)
            response.raise_for_status()
            task_id = response.json()['id']
            print(f'SUBMITTED round={number} id={task_id}', flush=True)
            deadline = time.monotonic() + 1800
            while time.monotonic() < deadline:
                response = session.get(base + f'/api/ecommerce/tasks/{task_id}', timeout=60)
                response.raise_for_status()
                task = response.json()
                if task['status'] not in {'queued', 'running'}:
                    break
                time.sleep(3)
            save(report_name, task)
            clean = task.get('options') or task['request']['options']
            assert clean['generation_style'] == 'standard_product'
            assert clean.get('prompt_policy') not in {'lookbook', 'free'}
            assert not any(k.startswith('lookbook_') for k in clean)
            assert task['status'] == 'succeeded', task.get('error')
            assert len(task['result']['images']) == 1
            assert task.get('agent_kind') != 'lookbook'
            assert task.get('pose_depth', {}).get('status') == 'succeeded'
            assert task.get('pose_anchor', {}).get('status') == 'succeeded'
            assert 'FINAL LOCAL PRODUCT EDIT' in task.get('generation_prompt', '')
            for i, url in enumerate(task['result']['images']):
                media = session.get(base + url, timeout=120)
                media.raise_for_status()
                (out / f'round-{number}-result-{i}.png').write_bytes(media.content)
            for kind in ('pose_depth', 'pose_anchor'):
                info = task.get(kind) or {}
                if info.get('url'):
                    media = session.get(base + info['url'], timeout=120)
                    media.raise_for_status()
                    (out / f'round-{number}-{kind}.png').write_bytes(media.content)
            results.append({'round': number, 'id': task_id, 'status': task['status'],
                            'pose_depth': task.get('pose_depth'), 'pose_anchor': task.get('pose_anchor')})
            save('verification.json', results)
            print(f'PASSED round={number} standard_product single image', flush=True)
    finally:
        server.should_exit = True
        thread.join(timeout=15)
        app.PERSON_DEPTH_WORKER.close()


if __name__ == '__main__':
    main()
