"""实际冻结EXE的多平台枚举/生成烟测；只访问本地HTTP模型替身。"""
from __future__ import annotations

import argparse
import base64
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import threading
import time

import httpx
from PIL import Image

ROOT=Path(__file__).resolve().parents[2]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary',type=Path);parser.add_argument('output',type=Path)
    args=parser.parse_args();out=args.output.resolve();out.mkdir(parents=True,exist_ok=True)
    calls=[];mode={'fail':False};lock=threading.Lock()

    class Model(BaseHTTPRequestHandler):
        def do_POST(self):
            content=self.rfile.read(int(self.headers['Content-Length']))
            if self.path.endswith('/images/edits'):
                message=BytesParser(policy=policy.default).parsebytes(b'Content-Type: '+self.headers['Content-Type'].encode()+b'\r\n\r\n'+content)
                fields={};images=[]
                for part in message.iter_parts():
                    name=part.get_param('name',header='content-disposition');value=part.get_payload(decode=True)
                    if name in ('image','image[]'):images.append(value)
                    else:fields[name]=value.decode()
                entry={'protocol':'openai','model':fields['model'],'size':fields['size'],'images':len(images),'path':self.path,
                       'auth_present':bool(self.headers.get('Authorization'))}
            else:
                body=json.loads(content);parts=body['contents'][0]['parts']
                images=[base64.b64decode(p['inlineData']['data']) for p in parts if p.get('inlineData')]
                entry={'protocol':'gemini','model':self.path.split('/models/')[-1].split(':')[0],
                       'resolution':body['generationConfig']['imageConfig']['imageSize'],'images':len(images),'path':self.path,
                       'auth_present':bool(self.headers.get('Authorization'))}
            with lock:calls.append(entry);failed=mode['fail']
            if failed:raw={'error':'isolated upstream failure'};status=503
            else:
                picture=Image.open(io.BytesIO(images[0])).convert('RGB');guide=Image.open(io.BytesIO(images[1])).convert('L')
                picture=Image.composite(Image.new('RGB',picture.size,'#3b7a88'),picture,guide)
                stream=io.BytesIO();picture.save(stream,format='PNG');encoded=base64.b64encode(stream.getvalue()).decode()
                raw={'data':[{'b64_json':encoded}]} if entry['protocol']=='openai' else {'candidates':[{'content':{'parts':[{'inlineData':{'mimeType':'image/png','data':encoded}}]}}]}
                status=200
            encoded=json.dumps(raw).encode();self.send_response(status);self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(encoded)));self.end_headers();self.wfile.write(encoded)
        def log_message(self,*_args):pass

    relay=ThreadingHTTPServer(('127.0.0.1',0),Model);threading.Thread(target=relay.serve_forever,daemon=True).start()
    with socket.socket() as probe:probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
    log=(out/'backend.log').open('wb');data=out/('data-'+secrets.token_hex(3))
    process=subprocess.Popen([str(args.binary.resolve()),'--data-dir',str(data),'--app-root',str(ROOT/'app'),'--host','127.0.0.1','--port',str(port),'--runtime-mode','desktop'],
        cwd=ROOT,stdout=log,stderr=log,env=dict(os.environ,HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1'),
        creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    try:
        with httpx.Client(base_url=f'http://127.0.0.1:{port}',trust_env=False,timeout=45) as client:
            for _ in range(120):
                if process.poll() is not None:raise RuntimeError('冻结后端启动失败，请查看backend.log')
                try:
                    if client.get('/api/health').status_code==200:break
                except httpx.TransportError:pass
                time.sleep(.5)
            else:raise RuntimeError('冻结后端启动超时')
            client.post('/api/account/register',json={'account':'providers'+secrets.token_hex(3),'password':secrets.token_urlsafe(20)}).raise_for_status()
            base_url=f'http://127.0.0.1:{relay.server_port}'
            providers=[
                {'id':'shiying','name':'Gemini Test','protocol':'gemini','base_url':base_url,'image_models':['gemini-test'],'api_key':'local-test-only'},
                {'id':'atlas-openai','name':'OpenAI Test','protocol':'openai','base_url':base_url,'image_models':['gpt-image-2','edit-image'],'api_key':'local-test-only'},
                {'id':'atlas-local','name':'Keyless Local','protocol':'openai','base_url':base_url,'image_models':['edit-image']},
                {'id':'atlas-local-gemini','name':'Keyless Gemini','protocol':'gemini','base_url':base_url,'image_models':['gemini-local']},
                {'id':'atlas-mixed','name':'Mixed Test','protocol':'openai','base_url':base_url,'image_models':['edit-image','gemini-override'],
                 'model_protocols':{'gemini-override':'gemini'},'api_key':'local-test-only'},
                {'id':'atlas-disabled','name':'Disabled Test','enabled':False,'protocol':'openai','base_url':base_url,'image_models':['off-image']},
                {'id':'atlas-unconfigured','name':'Not Configured','protocol':'openai','base_url':'https://never-used.invalid','image_models':['pending-image']},
                {'id':'atlas-chat','name':'Chat Only','protocol':'openai','base_url':base_url,'image_models':[],'chat_models':['chat-test']},
            ]
            client.put('/api/providers',json=providers).raise_for_status()
            # 宿主会补齐固定平台/默认模型；以保存后的规范配置核对全部图片平台。
            configured=client.get('/api/providers').raise_for_status().json()['providers']
            cap=client.get('/api/atlas/capabilities').raise_for_status().json();options={p['id']:p for p in cap['generation_options']}
            assert cap['all_image_providers'] is True
            expected={p['id'] for p in configured if p.get('image_models')};assert set(options)==expected,options
            assert options['atlas-local']['configured'] and options['atlas-local-gemini']['configured']
            assert not options['atlas-disabled']['configured'] and not options['atlas-unconfigured']['configured']
            assert options['atlas-mixed']['models']==['edit-image','gemini-override']
            assert 'local-test-only' not in json.dumps(cap)
            stream=io.BytesIO();Image.new('RGB',(96,72),'#748596').save(stream,format='PNG')
            doc=client.post('/api/atlas/documents',files={'image':('source.png',stream.getvalue(),'image/png')}).raise_for_status().json()
            doc.update(reviewed=True,slots=[{'slot_id':'SLOT_01','name':'Area','bbox':[20,10,40,40]}])
            doc=client.put('/api/atlas/documents/'+doc['document_id'],json=doc).raise_for_status().json()
            base='/api/atlas/documents/'+doc['document_id']+'/local';revision=0

            def poll(kind,jid):
                for _ in range(300):
                    result=client.get(base+'/'+kind+'/'+jid).raise_for_status().json()
                    if result['status'] not in ('queued','running'):return result
                    time.sleep(.05)
                raise RuntimeError('局部任务超时')

            def candidate(pid,model):
                nonlocal revision
                draft=client.put(base+'/drafts/SLOT_01',json={'prompt':'仅修改当前范围颜色','target':'region','provider_id':pid,'model':model,
                    'resolution':'2K','expected_revision':revision}).raise_for_status().json();revision=draft['revision']
                mask=client.post(base+'/masks',json={'slot_id':'SLOT_01','draft_revision':revision}).raise_for_status().json()
                assert poll('masks',mask['id'])['status']=='succeeded'
                result=client.post(base+'/candidates',json={'slot_id':'SLOT_01','draft_revision':revision,'mask_id':mask['id']}).raise_for_status().json()
                return poll('candidates',result['id'])

            routes=[]
            for pid,model,protocol in [('shiying','gemini-test','gemini'),('atlas-openai','gpt-image-2','openai'),
                                      ('atlas-local','edit-image','openai'),('atlas-local-gemini','gemini-local','gemini'),
                                      ('atlas-mixed','gemini-override','gemini')]:
                count=len(calls);result=candidate(pid,model);assert result['status']=='succeeded',result
                assert len(calls)==count+1 and calls[-1]['protocol']==protocol and calls[-1]['model']==model,calls
                assert calls[-1]['images']==2
                if protocol=='openai':assert max(map(int,calls[-1]['size'].split('x')))==2048
                else:assert calls[-1]['resolution']=='2K'
                if pid in ('atlas-local','atlas-local-gemini'):assert not calls[-1]['auth_present']
                assert result['draft']['provider_id']==pid and result['draft']['model']==model
                routes.append({'provider':pid,'model':model,'protocol':protocol})
            with lock:mode['fail']=True
            count=len(calls);failed=candidate('atlas-openai','edit-image')
            assert failed['status']=='unknown',failed
            assert len(calls)==count+1,'上游503不得自动补发或降级到其他平台'
            report={'status':'passed','binary':str(args.binary.resolve()),'all_image_providers':True,'visible_platforms':sorted(expected),
                'mixed_models_visible':True,'unavailable_platforms_visible':True,'keyless_local_ready':True,'gemini_without_empty_auth':True,
                'real_frozen_routes':routes,'unknown_failure_without_retry':True,'request_count':len(calls),'external_model_calls':0}
            (out/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False))
    except Exception as error:
        (out/'failure.json').write_text(json.dumps({'error':str(error),'calls':calls},ensure_ascii=False,indent=2),encoding='utf-8');raise
    finally:
        process.terminate()
        try:process.wait(timeout=15)
        except subprocess.TimeoutExpired:process.kill();process.wait(timeout=5)
        log.close();relay.shutdown();relay.server_close()


if __name__=='__main__':main()
