"""用已登录安装版的默认助手验证导演台工具循环，仅编辑内存中的合成工程。

会调用真实模型；不修改真实画布、不记录会话凭据。默认将非敏感验证结果保存在本地资料。
"""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import argparse
import sqlite3
import subprocess
import sys
import threading
import time

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from canvas_core.secrets import default_secret_protector


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--max-rounds', type=int, default=6)
    args = parser.parse_args()
    installed = Path('D:/Program Files/SHIYIN AI')
    database = installed / 'data/system/accounts.db'
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as connection:
        row = connection.execute('SELECT token_encrypted FROM desktop_login WHERE id=1').fetchone()
    if not row:
        raise SystemExit('未保存桌面登录，无法验证安装版助手接口')
    token = default_secret_protector().unprotect(bytes(row[0]))
    with httpx.Client(base_url='http://127.0.0.1:7777', cookies={'canvas_account_session': token}, timeout=180) as client:
        response = client.get('/api/providers')
        response.raise_for_status()
        config = response.json()
        enabled = [item for item in config['providers'] if item.get('enabled', True) and item.get('chat_models')]
        provider = next((item for item in enabled if item['id'] == config.get('default_provider_ids', {}).get('chat')), None)
        if provider is None:
            raise SystemExit('未配置可用的默认 AI 助手')
        provider_id, model = provider['id'], provider['chat_models'][0]
        requests = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                try:
                    if self.path != '/generate':
                        self.send_error(404)
                        return
                    size = int(self.headers.get('Content-Length', '0'))
                    if size <= 0 or size > 1_000_000:
                        self.send_error(413)
                        return
                    payload = json.loads(self.rfile.read(size))
                    payload.update(provider=provider_id, model=model, ms_model='', retry_524=0, web_search=False)
                    upstream = client.post('/api/canvas-llm', json=payload)
                    try:
                        feedback = json.loads(payload['message']).get('toolError', '')
                    except (ValueError, AttributeError):
                        feedback = ''
                    requests.append({'status': upstream.status_code, 'reply': upstream.json().get('text', '')[:7777], 'feedback': feedback})
                    self.send_response(upstream.status_code)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(upstream.content)
                except Exception:
                    self.send_error(502, 'Assistant request failed')

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        node_source = r'''
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const {runDirectorAgent}=await import(pathToFileURL(resolve('src/director/agent.mjs')));
const t=p=>({position:p,rotation:[0,0,0],scale:[1,1,1]});
const project={version:1,scene:{backgroundColor:'#000000'},assets:[],activeCameraId:'cam1',timeline:{durationSeconds:5,tracks:[]},
objects:[{id:'person1',kind:'character',name:'人物',bodyType:'mannequin',color:'#4F8EF7',visible:true,locked:false,transform:t([0,0,0]),characterRig:{rigType:'ue4-mannequin',controls:{}}},
{id:'cam_obj1',kind:'camera',linkedCameraId:'cam1',transform:t([0,2,8])},{id:'cam_obj2',kind:'camera',linkedCameraId:'cam2',transform:t([5,2,8])}],
cameras:[{id:'cam1',name:'机位一',fov:50,transform:t([0,2,8]),target:[0,1,0],targetMode:'manual'},
{id:'cam2',name:'机位二',fov:35,transform:t([5,2,8]),target:[0,1,0],targetMode:'manual'}]};
const baseline=structuredClone(project);
const result=await runDirectorAgent({project,instruction:'将当前机位 cam1 的 fov 从 50 改为 62。保留所有人物、其他机位和时间轴，不添加轨道。',scope:'camera',cameraId:'cam1',
signal:new AbortController().signal,maxRounds:MAX_ROUNDS,request:async(body,signal)=>{const response=await fetch(PROXY_URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});if(!response.ok)throw new Error('真实助手 HTTP '+response.status);return response.json();}});
assert.equal(result.project.cameras[0].fov,62);assert.deepEqual(result.project.objects,baseline.objects);assert.deepEqual(result.project.cameras[1],baseline.cameras[1]);assert.deepEqual(project,baseline);
console.log(JSON.stringify({passed:true,rounds:result.rounds,name:result.name,fov:result.project.cameras[0].fov,otherObjectsUnchanged:true,originalUnchanged:true}));
'''.replace('PROXY_URL', json.dumps(f'http://127.0.0.1:{server.server_port}/generate')).replace('MAX_ROUNDS', str(max(1, min(16, args.max_rounds))))
        started = time.monotonic()
        try:
            result = subprocess.run(['node', '--input-type=module', '-'], input=node_source, text=True, encoding='utf-8', cwd=ROOT, capture_output=True, timeout=650)
            report = json.loads(result.stdout.strip()) if not result.returncode else {'passed':False, 'error':result.stderr[-1000:]}
            report.update(provider=provider_id, model=model, elapsedSeconds=round(time.monotonic()-started, 2), requests=requests)
            destination = ROOT / '本地资料/产出/验证输出/director-workbench/真实AI验证.json'
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
            print(json.dumps({key:value for key,value in report.items() if key != 'requests'}, ensure_ascii=False))
            if result.returncode:
                raise SystemExit('真实助手验证未通过，具体工具反馈已写入本地验证报告')
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    main()
