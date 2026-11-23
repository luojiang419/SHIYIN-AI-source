"""在独立数据目录验证源码或已编译后端的配置恢复。"""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import uuid
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import io
from PIL import Image

import requests


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--stage',default='')
    parser.add_argument('--verify-defaults',action='store_true',help='同时验证编译后端的分类默认与个人偏好优先')
    parser.add_argument('--output',default='.codex-tmp/api-config-runtime')
    args=parser.parse_args()
    verify_defaults=not args.stage or args.verify_defaults
    root=Path(__file__).resolve().parents[1]
    output=(root/args.output).resolve();output.mkdir(parents=True,exist_ok=True)
    data=output/('data-'+uuid.uuid4().hex[:8])
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    base=f'http://127.0.0.1:{port}'
    calls=[]
    image_buffer=io.BytesIO();Image.new('RGB',(64,64),'white').save(image_buffer,format='PNG')
    class Upstream(BaseHTTPRequestHandler):
        def do_POST(self):
            payload=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            calls.append({'path':self.path,'model':payload.get('model'),'authorization':self.headers.get('Authorization')})
            if 'video' in self.path:
                value={'video_url':'/assets/output/default-api-test.mp4'}
            elif 'images' in self.path:
                value={'data':[{'b64_json':base64.b64encode(image_buffer.getvalue()).decode()}]}
            else:
                value={'choices':[{'message':{'content':'runtime-call-ok','role':'assistant'}}]}
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps(value).encode())
        def log_message(self,*_args):pass
    upstream=ThreadingHTTPServer(('127.0.0.1',0),Upstream)
    threading.Thread(target=upstream.serve_forever,daemon=True).start()
    session=requests.Session()
    executable=Path(args.stage).resolve()/'app/backend/canvas-backend/canvas-backend.exe' if args.stage else None
    command=[str(executable)] if executable else [sys.executable,str(root/'main.py')]
    app_root=str(Path(args.stage).resolve()/'app') if args.stage else str(root)
    command+=['--host','127.0.0.1','--port',str(port),'--data-dir',str(data),'--app-root',app_root,'--portable-root',str(output)]
    process=None;log=(output/'server.log').open('w',encoding='utf-8')
    def start():
        nonlocal process
        env=os.environ.copy();env.update(CANVAS_DATA_DIR=str(data),CANVAS_APP_ROOT=app_root,CANVAS_PORTABLE_ROOT=str(output))
        process=subprocess.Popen(command,cwd=root,env=env,stdout=log,stderr=log,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        deadline=time.time()+100
        while time.time()<deadline:
            if process.poll() is not None:raise RuntimeError('测试后端退出，请查看 server.log')
            try:
                if session.get(base+'/api/health',timeout=2).ok:return
            except requests.RequestException:pass
            time.sleep(.3)
        raise RuntimeError('后端启动超时')
    def stop():
        if process and process.poll() is None:
            process.terminate();process.wait(timeout=20)
    def call(method,path,**kwargs):
        response=session.request(method,base+path,timeout=30,**kwargs)
        if not response.ok:raise RuntimeError(f'{method} {path}: {response.status_code} {response.text[:300]}')
        return response
    try:
        start()
        call('POST','/api/account/register',json={'account':'apicardtest','password':'Test-password-230'})
        item={'id':'legacy-customer','name':'旧版客户配置','base_url':f'http://127.0.0.1:{upstream.server_port}/v1','protocol':'openai','image_models':['image-old'],'video_models':['video-old'],'chat_models':['chat-old'],'api_key':'runtime-test-key-230'}
        call('PUT','/api/providers/cards/legacy-customer',json=item)
        before=call('GET','/api/providers').json()['providers']
        if verify_defaults:
            defaults={kind:item['id'] for kind in ('image','video','chat')}
            selected=call('PUT','/api/providers/defaults',json={'provider_id':item['id'],'categories':list(defaults)}).json()
            assert selected['default_provider_ids']==defaults
            assert call('GET','/api/runtime/config').json()['default_provider_ids']==defaults
            call('POST','/api/chat',json={'message':'default chat test'})
            assert calls[-1]['model']=='chat-old' and calls[-1]['authorization']=='Bearer runtime-test-key-230'
            call('POST','/api/online-image',json={'prompt':'default image test','provider_id':'','auto_optimize_prompt':False})
            assert calls[-1]['model']=='image-old' and calls[-1]['authorization']=='Bearer runtime-test-key-230'
            call('POST','/api/canvas-video',json={'prompt':'default video test'})
            assert calls[-1]['model']=='video-old' and calls[-1]['authorization']=='Bearer runtime-test-key-230'
            preferred={**item,'id':'preferred-customer','name':'个人偏好平台','api_key':'runtime-preferred-key',
                       'image_models':['preferred-image'],'video_models':['preferred-video'],'chat_models':[]}
            call('PUT','/api/providers/cards/preferred-customer',json=preferred)
            call('PUT','/api/personal-preferences',json={'defaultImageProvider':preferred['id'],'defaultVideoProvider':preferred['id']})
            call('POST','/api/online-image',json={'prompt':'preference image test','provider_id':'','auto_optimize_prompt':False})
            assert calls[-1]['model']=='preferred-image' and calls[-1]['authorization']=='Bearer runtime-preferred-key'
            call('POST','/api/canvas-video',json={'prompt':'preference video test'})
            assert calls[-1]['model']=='preferred-video' and calls[-1]['authorization']=='Bearer runtime-preferred-key'
            call('POST','/api/canvas-video',json={'prompt':'explicit video test','provider_id':item['id'],'model':'video-old'})
            assert calls[-1]['model']=='video-old' and calls[-1]['authorization']=='Bearer runtime-test-key-230'
            call('PUT','/api/personal-preferences',json={'defaultImageProvider':'','defaultVideoProvider':''})
        chat_result=call('POST','/api/chat',json={'message':'test','provider':item['id'],'model':'chat-old'}).json()
        assert chat_result['message']['content']=='runtime-call-ok'
        call('PUT','/api/providers/cards/legacy-customer',json={'id':item['id'],'name':'已编辑旧配置'})
        export=call('POST','/api/providers/backup',json={'password':'Backup-password-230','save_local':True}).content
        assert b'runtime-test-key-230' not in export
        (output/'roundtrip.backup').write_bytes(export)
        call('DELETE','/api/providers/cards/minimax-h3')
        call('DELETE','/api/providers/cards/legacy-customer')
        deleted_ids={p['id'] for p in call('GET','/api/providers').json()['providers']}
        assert 'legacy-customer' not in deleted_ids and 'minimax-h3' not in deleted_ids
        bad=session.post(base+'/api/providers/backup/preview',files={'file':('config.backup',export)},data={'password':'wrong-password'},timeout=30)
        assert bad.status_code==400
        form={'password':'Backup-password-230'}
        preview=call('POST','/api/providers/backup/preview',files={'file':('config.backup',export)},data=form).json()
        assert preview['added']>=2 and preview['has_secrets']
        imported=call('POST','/api/providers/backup/import',files={'file':('config.backup',export)},data=form).json()
        listing=call('GET','/api/providers/backups').json()['backups']
        assert any(entry['name']==imported['rollback_backup'] for entry in listing)
        call('GET','/api/providers/backups/'+imported['rollback_backup'])
        stop();start()
        call('POST','/api/account/login',json={'account':'apicardtest','password':'Test-password-230'})
        after=call('GET','/api/providers').json()['providers']
        restored=next(p for p in after if p['id']==item['id'])
        assert restored['name']=='已编辑旧配置' and restored['has_key']
        if verify_defaults:
            assert call('GET','/api/providers').json()['default_provider_ids']==defaults
        for key in ('image_models','video_models','chat_models'):assert restored[key]==item[key]
        chat_result=call('POST','/api/chat',json={'message':'test restored','provider':item['id'],'model':'chat-old'}).json()
        assert chat_result['message']['content']=='runtime-call-ok'
        image_result=call('POST','/api/chat',json={'message':'image test','provider':item['id'],'model':'image-old','mode':'image'}).json()
        assert image_result['message']['image_url']
        assert len(calls)>=3 and all(c['authorization'] in {'Bearer runtime-test-key-230','Bearer runtime-preferred-key'} for c in calls)
        for previous in before:
            if previous['id']!=item['id']:
                current=next(p for p in after if p['id']==previous['id'])
                for key in ('base_url','image_models','video_models','chat_models'):assert current.get(key)==previous.get(key)
        # 自动回退文件必须精确恢复导入前快照，而不是继续按普通备份合并。
        rollback_content=call('GET','/api/providers/backups/'+imported['rollback_backup']).content
        rollback_preview=call('POST','/api/providers/backup/preview',files={'file':('rollback.backup',rollback_content)},data=form).json()
        assert rollback_preview['restore_mode']=='replace' and rollback_preview['removed']>=2
        call('POST','/api/providers/backup/import',files={'file':('rollback.backup',rollback_content)},data=form)
        rolled_back_ids={p['id'] for p in call('GET','/api/providers').json()['providers']}
        assert 'legacy-customer' not in rolled_back_ids and 'minimax-h3' not in rolled_back_ids
        recreated=call('PUT','/api/providers/cards/legacy-customer',json={**item,'api_key':''}).json()['provider']
        assert not recreated['has_key']
        result={'passed':True,'packaged':bool(executable),'old_provider_preserved':True,'restart_restored_key':True,'exact_rollback_restored':True,'explicit_defaults_and_preference_priority':verify_defaults,'backup_count':len(listing),'upstream_calls':len(calls)}
        (output/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(result,ensure_ascii=False))
    finally:
        stop();log.close();upstream.shutdown();upstream.server_close()


if __name__=='__main__':main()

