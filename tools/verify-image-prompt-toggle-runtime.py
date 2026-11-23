"""独立数据目录与本地模拟上游验证图片生成节点提示词优化开关。"""
import base64
import argparse
import io
import json
import os
import socket
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import requests
from PIL import Image


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--stage',type=Path,help='验证热更新 files 根目录中的编译后端')
    parser.add_argument('--output',default='.codex-tmp/image-prompt-toggle-runtime')
    args=parser.parse_args()
    root=Path(__file__).resolve().parents[1]
    output=root/args.output
    output.mkdir(parents=True,exist_ok=True)
    data=output/f'data-{uuid.uuid4().hex[:8]}'
    image_buffer=io.BytesIO()
    Image.new('RGB',(64,64),'white').save(image_buffer,format='PNG')
    calls=[]
    class Upstream(BaseHTTPRequestHandler):
        def do_POST(self):
            body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            kind='image' if 'images' in self.path else 'optimizer'
            calls.append({'kind':kind,'model':body.get('model'),'prompt':body.get('prompt')})
            analysis={'intent_summary':'保持原始人物与姿态','subject':['参考人物'],'composition':'自然构图'}
            value={'data':[{'b64_json':base64.b64encode(image_buffer.getvalue()).decode()}]} if kind=='image' else {
                'choices':[{'message':{'role':'assistant','content':json.dumps(analysis,ensure_ascii=False)}}]}
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
            self.wfile.write(json.dumps(value).encode())
        def log_message(self,*_args):pass
    upstream=ThreadingHTTPServer(('127.0.0.1',0),Upstream)
    threading.Thread(target=upstream.serve_forever,daemon=True).start()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    base=f'http://127.0.0.1:{port}'
    app_root=args.stage.resolve()/'app' if args.stage else root
    executable=app_root/'backend/canvas-backend/canvas-backend.exe' if args.stage else None
    command=([str(executable)] if executable else [sys.executable,str(root/'main.py')])+[
             '--host','127.0.0.1','--port',str(port),'--data-dir',str(data),'--app-root',str(app_root),'--portable-root',str(output)]
    session=requests.Session()
    process=None
    log=(output/'server.log').open('w',encoding='utf-8')
    def start():
        nonlocal process
        env={**os.environ,'CANVAS_DATA_DIR':str(data),'CANVAS_APP_ROOT':str(app_root),'CANVAS_PORTABLE_ROOT':str(output)}
        process=subprocess.Popen(command,cwd=root,env=env,stdout=log,stderr=log,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        deadline=time.time()+100
        while time.time()<deadline:
            if process.poll() is not None:raise RuntimeError('测试后端退出，请检查 server.log')
            try:
                if session.get(base+'/api/health',timeout=2).ok:return
            except requests.RequestException:pass
            time.sleep(.3)
        raise RuntimeError('测试后端启动超时')
    def stop():
        if process and process.poll() is None:process.terminate();process.wait(timeout=20)
    def call(method,path,**kwargs):
        response=session.request(method,base+path,timeout=40,**kwargs)
        if not response.ok:raise RuntimeError(f'{method} {path}: {response.status_code} {response.text[:300]}')
        return response.json()
    def generate(kind,optimized,**extra):
        before=len(calls)
        result=call('POST','/api/online-image',json={'prompt':'保持人物原貌和姿态','provider_id':'toggle-api','model':'test-image',
                                                'prompt_context':{'node_type':kind},**extra})
        added=calls[before:]
        assert [item['kind'] for item in added]==(['optimizer','image'] if optimized else ['image']),added
        assert result['prompt_optimization']['status']==('optimized' if optimized else 'disabled')
        assert added[-1]['prompt']==result['prompt']
        if not optimized:assert result['prompt']=='保持人物原貌和姿态'
        assert result['prompt_original']=='保持人物原貌和姿态'
        return result
    try:
        start()
        call('POST','/api/account/register',json={'account':'prompttoggle','password':'Test-prompt-toggle-237'})
        call('PUT','/api/providers/cards/toggle-api',json={'id':'toggle-api','name':'测试图片与助手','protocol':'openai',
             'base_url':f'http://127.0.0.1:{upstream.server_port}/v1','image_models':['test-image'],'chat_models':['test-chat'],
             'api_key':'local-fixture-only'})
        call('PUT','/api/providers/defaults',json={'provider_id':'toggle-api','categories':['image','chat']})
        assert call('GET','/api/app-settings')['image_node_prompt_optimization'] is False
        generate('generator',False)
        generate('generator',False,auto_optimize_prompt=True)  # 旧客户端的 true 也必须遵循设置。
        assert call('PUT','/api/app-settings',json={'image_node_prompt_optimization':True})['image_node_prompt_optimization'] is True
        generate('generator',True)
        stop();start()
        call('POST','/api/account/login',json={'account':'prompttoggle','password':'Test-prompt-toggle-237'})
        assert call('GET','/api/app-settings')['image_node_prompt_optimization'] is True
        generate('generator',True)
        call('PUT','/api/app-settings',json={'image_node_prompt_optimization':False})
        generate('generator',False)
        generate('lookbook',True)
        generate('batchGenerator',True)
        generate('film-storyboard',False,auto_optimize_prompt=False)
        # 验证画布异步提交也采用关闭后的有效状态。
        before=len(calls)
        task=call('POST','/api/canvas-image-tasks',json={'prompt':'保持人物原貌和姿态','provider_id':'toggle-api','model':'test-image',
                                                    'prompt_context':{'node_type':'generator'}})
        deadline=time.time()+30
        while time.time()<deadline:
            status=call('GET','/api/canvas-image-tasks/'+task['task_id'])
            if status['status'] in {'succeeded','failed'}:break
            time.sleep(.2)
        assert status['status']=='succeeded',status
        assert status['request']['auto_optimize_prompt'] is False
        assert [entry['kind'] for entry in calls[before:]]==['image']
        result={'passed':True,'packaged':bool(executable),'restart_persisted':True,'scope_isolated':True,'async_task_disabled':True,
                'image_calls':sum(item['kind']=='image' for item in calls),'optimizer_calls':sum(item['kind']=='optimizer' for item in calls)}
        (output/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(result,ensure_ascii=False))
    finally:
        stop();log.close();upstream.shutdown();upstream.server_close()


if __name__=='__main__':main()
