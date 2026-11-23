"""隔离启动冻结候选，核对目录、参数结构与错误提交，不调用生成。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import time

import requests

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('candidate', type=Path)
parser.add_argument('--report', type=Path, required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
stage = root/'.codex-tmp/image-workflow-smoke'
stage.mkdir(parents=True, exist_ok=True)
exe = stage/'canvas-backend.exe'
shutil.copy2(args.candidate, exe)
if not (stage/'_internal').exists():
    os.symlink('D:/Program Files/SHIYIN AI/app/backend/canvas-backend/_internal', stage/'_internal', target_is_directory=True)
token = secrets.token_hex(32)
port = 8978
command = [str(exe), '--host', '127.0.0.1', '--port', str(port), '--data-dir', str(stage/'data'),
           '--app-root', 'D:/Program Files/SHIYIN AI/app', '--portable-root', str(stage),
           '--runtime-mode', 'server', '--desktop-token', token, '--parent-pid', str(os.getpid())]
session = requests.Session(); base = f'http://127.0.0.1:{port}'
with (stage/'stdout.log').open('wb') as stdout, (stage/'stderr.log').open('wb') as stderr:
    process = subprocess.Popen(command, cwd=stage, stdout=stdout, stderr=stderr, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        for _ in range(150):
            if process.poll() is not None:
                raise RuntimeError('候选后端提前退出，请检查隔离日志')
            try:
                if session.get(base+'/api/health', timeout=.5).status_code == 200:
                    break
            except requests.RequestException:
                pass
            time.sleep(.2)
        else:
            raise RuntimeError('候选后端未就绪')
        credentials = {'account': 'workflowvalidation', 'password': 'LocalWorkflowValidation2026!'}
        registered = session.post(base+'/api/account/register', json=credentials, timeout=10)
        if registered.status_code == 409:
            registered = session.post(base+'/api/account/login', json=credentials, timeout=10)
        assert registered.status_code in (200, 201), registered.text
        response = session.get(base+'/api/runtime/providers', timeout=15)
        assert response.status_code == 200, response.text
        provider = next(p for p in response.json()['providers'] if p['id'] == 'local-qwen-image')
        workflows = [m for m in provider['image_models'] if m.startswith('workflow:')]
        assert len(workflows) >= 2, provider
        schema = session.get(base+'/openapi.json', timeout=15).json()
        reference = schema['paths']['/api/online-image-tasks']['post']['requestBody']['content']['application/json']['schema']['$ref'].split('/')[-1]
        assert 'generation_parameters' in schema['components']['schemas'][reference]['properties']
        response = session.post(base+'/api/online-image-tasks', json={'prompt': 'x', 'provider_id': 'local-qwen-image', 'model': 'workflow:does-not-exist'}, timeout=15)
        assert response.status_code == 422, response.text
        assert session.get(base+'/api/online-image-tasks', timeout=10).json()['tasks'] == []
        response = session.get(base+'/api/runtime/image-models/local-qwen-image', timeout=15)
        assert response.status_code == 200, response.text
        report = {'health': 200, 'workflows': workflows, 'parameter_schema': True,
                  'invalid_workflow_rejected_before_queue': True, 'generation_requests': 0,
                  'candidate_sha256': hashlib.sha256(exe.read_bytes()).hexdigest()}
    finally:
        try:
            session.post(base+'/api/runtime/shutdown', headers={'x-desktop-token': token}, timeout=5)
        except requests.RequestException:
            pass
        process.wait(timeout=20)
args.report.parent.mkdir(parents=True, exist_ok=True)
args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(report, ensure_ascii=False))
