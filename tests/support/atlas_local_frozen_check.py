"""真实冻结后端的账号隔离/自动蒙版烟测，不提交生图请求。"""
import io
import base64
import hashlib
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time

import httpx
import numpy as np
from PIL import Image

ROOT=Path(__file__).resolve().parents[2]
OUT=Path(sys.argv[2]).resolve() if len(sys.argv)>2 else ROOT/'.codex-artifacts/atlas-local-edit-demo/frozen-check'
OUT.mkdir(parents=True,exist_ok=True)
binary=Path(sys.argv[1]).resolve()
data=OUT/('data-'+secrets.token_hex(3))
component=data/'system/components/cutout-runtime'
component.mkdir(parents=True)
legacy=Path('D:/Program Files/SHIYIN AI/data/system/components/cutout-runtime')
(component/'current.json').write_bytes((legacy/'current.json').read_bytes())
subprocess.run(['powershell','-NoProfile','-Command',
    f"New-Item -ItemType Junction -Path '{component / 'installations'}' -Target '{legacy / 'installations'}' | Out-Null"],check=True)
# 冻结 smoke 重放已真实视觉请求得到的定位，SAM 在实际冻结进程中推理；不把响应重放称为在线全链路。
fixture=json.loads((ROOT/'.codex-artifacts/atlas-local-edit-demo/sam-production-check/right-locator-response.json').read_text(encoding='utf8'))
vision_requests=[]
class VisionReplay(BaseHTTPRequestHandler):
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        assert body['generationConfig']['responseSchema']['required']==['box_2d','positive_points','negative_points','confidence']
        image=next(p['inlineData']['data'] for p in body['contents'][0]['parts'] if 'inlineData' in p)
        vision_requests.append(hashlib.sha256(base64.b64decode(image)).hexdigest())
        raw=json.dumps({'candidates':[{'content':{'parts':[{'text':fixture['text']}]}}]}).encode()
        self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(raw)
    def log_message(self,*args):pass
relay=ThreadingHTTPServer(('127.0.0.1',8951),VisionReplay)
threading.Thread(target=relay.serve_forever,daemon=True).start()
env=dict(os.environ,HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',ATLAS_MASK_DEBUG='1')
log=(OUT/'backend.log').open('wb')
process=subprocess.Popen([str(binary),'--data-dir',str(data),'--app-root',str(ROOT/'app'),
    '--host','127.0.0.1','--port','8947','--runtime-mode','desktop'],cwd=ROOT,env=env,
    stdout=log,stderr=log,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
try:
    with httpx.Client(base_url='http://127.0.0.1:8947',timeout=30,trust_env=False) as client:
        for _ in range(120):
            if process.poll() is not None:raise RuntimeError('冻结后端启动退出，请检查独立日志')
            try:
                response=client.get('/api/health')
                if response.status_code==200:break
            except httpx.TransportError:pass
            time.sleep(.5)
        else:raise RuntimeError('冻结后端启动超时')
        credentials={'account':'atlascheck'+secrets.token_hex(3),'password':secrets.token_urlsafe(20)}
        client.post('/api/account/register',json=credentials).raise_for_status()
        configured=client.put('/api/providers',json=[{'id':'shiying','name':'冻结验收隔离视觉重放','base_url':'http://127.0.0.1:8951','protocol':'gemini','image_models':['gemini-3-pro-image-preview'],'api_key':'local-replay-placeholder'}]);configured.raise_for_status()
        cap=client.get('/api/atlas/local/capabilities');cap.raise_for_status()
        assert cap.json()['fashion']['available'],cap.text
        document=client.post('/api/atlas/documents/default',json={});document.raise_for_status();did=document.json()['document_id']
        base='/api/atlas/documents/'+did+'/local'
        draft=client.put(base+'/drafts/SLOT_03',json={'prompt':'仅将裤子改为棕色','target':'pants','expected_revision':0})
        draft.raise_for_status()
        pending=client.post(base+'/masks',json={'slot_id':'SLOT_03','draft_revision':draft.json()['revision']})
        pending.raise_for_status();mid=pending.json()['id']
        for _ in range(240):
            response=client.get(base+'/masks/'+mid);response.raise_for_status();mask=response.json()
            if mask['status'] not in ('queued','running'):break
            time.sleep(.5)
        assert mask['status']=='succeeded',mask
        response=client.get(mask['mask_url']);response.raise_for_status()
        result=Image.open(io.BytesIO(response.content)).convert('L');result.save(OUT/'automatic-mask.png')
        values=np.asarray(result)
        assert result.size==(770,884) and np.count_nonzero(values)>10000
        assert np.count_nonzero(values[:280])==0
        assert values[360,663]==255
        # 真实冻结模块必须包含蒙版编辑后的 revision 失效保护。
        painted=client.post(base+'/masks/'+mid+'/paint',files={'image':('mask.png',response.content,'image/png')})
        painted.raise_for_status();assert painted.json()['draft_revision']==draft.json()['revision']+1
        restored=client.get(base).json()['masks']['SLOT_03']
        assert restored['id']==painted.json()['id'] and restored['manual']
        fixture_source=ROOT/'.codex-artifacts/atlas-local-edit-demo/sam-production-check/right-locator.png'
        assert vision_requests==[hashlib.sha256(fixture_source.read_bytes()).hexdigest()]
        evidence={'status':'passed','binary':str(binary),'document_id':did,'model':cap.json()['fashion']['model'],
                  'sam_inference_offline':True,'vision_locator_replay_model':fixture['model'],'vision_requests':len(vision_requests),'mask_size':list(result.size),'mask_pixels':int(np.count_nonzero(values)),
                  'paint_increments_draft_revision':True,'manual_mask_restored':True,'replay_input_matches_actual_image':True,'ai_generation_calls':0}
        (OUT/'result.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding='utf8')
        print(json.dumps(evidence,ensure_ascii=False))
finally:
    process.terminate()
    try:process.wait(timeout=15)
    except subprocess.TimeoutExpired:process.kill();process.wait(timeout=5)
    log.close()
    relay.shutdown();relay.server_close()
