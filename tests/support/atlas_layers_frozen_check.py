"""实际冻结后端验收：隔离账号、HTTP模型替身、并发/重试/取消、图层与版本清理，不访问外部模型。"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import numpy as np
from PIL import Image, ImageDraw

ROOT=Path(__file__).resolve().parents[2]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary',type=Path);parser.add_argument('output',type=Path)
    args=parser.parse_args();binary=args.binary.resolve();out=args.output.resolve();out.mkdir(parents=True,exist_ok=True)
    lock=threading.Lock();calls=[];mode={'phase':'initial','fail':True};entered=threading.Event();release=threading.Event()
    initial_barrier=threading.Barrier(3)
    class Model(BaseHTTPRequestHandler):
        def do_POST(self):
            payload=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            parts=payload['contents'][0]['parts'];prompt=parts[0]['text']
            policies=json.JSONDecoder().raw_decode(prompt[prompt.index('[{"slot_id"'):])[0]
            images=[p['inlineData']['data'] for p in parts if 'inlineData' in p]
            assert len(images)<=12
            with lock:
                record={'started':time.monotonic(),'phase':mode['phase'],'ids':[p['slot_id'] for p in policies],'images':len(images)};calls.append(record)
                fail=mode['phase']=='retry' and record['ids']==['SLOT_11'] and mode['fail']
                if fail:mode['fail']=False
                cancelled=mode['phase']=='cancel'
            if record['phase']=='initial':initial_barrier.wait(timeout=20)
            if cancelled:entered.set();release.wait(10)
            time.sleep(.25)
            if fail:
                raw=json.dumps({'error':'isolated test failure'}).encode();status=503
            else:
                picture=Image.open(io.BytesIO(base64.b64decode(images[0]))).convert('RGB');draw=ImageDraw.Draw(picture)
                for policy in policies:
                    x,y,w,h=policy['bbox_in_input_canvas'];draw.rectangle((x,y,x+w-1,y+h-1),fill='#527c6d')
                if 'Numbered boxes are localization anchors' in prompt:
                    left=min(p['bbox_in_input_canvas'][0] for p in policies)
                    top=min(p['bbox_in_input_canvas'][1] for p in policies)
                    right=max(p['bbox_in_input_canvas'][0]+p['bbox_in_input_canvas'][2]-1 for p in policies)
                    bottom=max(p['bbox_in_input_canvas'][1]+p['bbox_in_input_canvas'][3]-1 for p in policies)
                    draw.rectangle((left,top,right,bottom),fill='#527c6d')
                data=io.BytesIO();picture.save(data,format='PNG')
                raw=json.dumps({'candidates':[{'content':{'parts':[{'inlineData':{'mimeType':'image/png','data':base64.b64encode(data.getvalue()).decode()}}]}}]}).encode();status=200
            with lock:record['finished']=time.monotonic()
            self.send_response(status);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(raw)
        def log_message(self,*args):pass
    relay=ThreadingHTTPServer(('127.0.0.1',0),Model);threading.Thread(target=relay.serve_forever,daemon=True).start()
    with socket.socket() as probe:
        probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
    data=out/('data-'+secrets.token_hex(3));log=(out/'backend.log').open('wb')
    process=subprocess.Popen([str(binary),'--data-dir',str(data),'--app-root',str(ROOT),'--host','127.0.0.1','--port',str(port),'--runtime-mode','desktop'],cwd=ROOT,stdout=log,stderr=log,
        env=dict(os.environ,HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1'),creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    try:
        with httpx.Client(base_url=f'http://127.0.0.1:{port}',timeout=40,trust_env=False) as client:
            for _ in range(120):
                if process.poll() is not None:raise RuntimeError('冻结后端启动失败，请查看backend.log')
                try:
                    if client.get('/api/health').status_code==200:break
                except httpx.TransportError:pass
                time.sleep(.5)
            else:raise RuntimeError('冻结后端启动超时')
            client.post('/api/account/register',json={'account':'atlascheck'+secrets.token_hex(3),'password':secrets.token_urlsafe(20)}).raise_for_status()
            client.put('/api/providers',json=[{'id':'shiying','name':'隔离HTTP测试模型','base_url':f'http://127.0.0.1:{relay.server_port}','protocol':'gemini','image_models':['gemini-3-pro-image-preview'],'api_key':'local-test-only'}]).raise_for_status()
            cap=client.get('/api/atlas/capabilities').json();assert cap['max_replacement_references']==10 and cap['max_concurrency']==4
            source=Image.fromarray(np.random.default_rng(42).integers(0,256,(72,96,3),dtype=np.uint8));image=io.BytesIO();source.save(image,format='PNG')
            response=client.post('/api/atlas/documents',files={'image':('source.png',image.getvalue(),'image/png')});response.raise_for_status();document=response.json();did=document['document_id'];base='/api/atlas/documents/'+did+'/local'
            document.update(reviewed=True,slots=[{'slot_id':f'SLOT_{i+1:02d}','name':f'Area {i+1}','bbox':[2+i%4*23,2+i//4*11,18,8],'z_index':i} for i in range(24)])
            response=client.put('/api/atlas/documents/'+did,json=document);response.raise_for_status();document=response.json()
            ref=client.post('/api/atlas/references',files={'image':('reference.png',image.getvalue(),'image/png')}).json()['reference_id']
            saved_prompt='仅调整第一个图层的颜色，保留其他区域'
            client.put(base+'/drafts/SLOT_01',json={'prompt':saved_prompt,'target':'region','expected_revision':0}).raise_for_status()
            assert not calls  # 保存修改不得触发定位或生成模型。
            def state():return client.get(base).raise_for_status().json()
            def poll(jid):
                for _ in range(300):
                    value=client.get('/api/atlas/jobs/'+jid).raise_for_status().json()
                    if value['status'] not in ('running','prepared'):return value
                    time.sleep(.05)
                raise RuntimeError('冻结分组任务超时')
            def prepare(count):
                payload={'document_id':did,'version':document['version'],'mode':'quick','bindings':{s['slot_id']:ref for s in document['slots'][:count]},'concurrency':4,'provider_id':'shiying','model':'gemini-3-pro-image-preview'}
                return client.post('/api/atlas/jobs/prepare',json=payload).raise_for_status().json()
            job=prepare(24);assert [len(g['slot_ids']) for g in job['groups']]==[10,10,4]
            client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status();job=poll(job['job_id']);assert job['status']=='succeeded',job
            initial=[c for c in calls if c['phase']=='initial'];assert len(initial)==3 and max(c['started'] for c in initial)<min(c['finished'] for c in initial),initial
            value=state();assert len(value['candidates'])==24 and not value['active']
            assert next(c for c in value['candidates'] if c['slot_id']=='SLOT_01')['draft']['prompt']==saved_prompt
            value=client.post(base+'/layers/apply',json={'expected_revision':value['revision'],'candidate_ids':[c['id'] for c in value['candidates']]}).raise_for_status().json()
            assert len(value['layer_previews'])==24
            preview_before=value['layer_previews']['SLOT_02']['url']
            patch=Image.open(io.BytesIO(client.get(preview_before).raise_for_status().content)).convert('RGBA');assert patch.size==(18,8)
            settings=[{'slot_id':s['slot_id'],'visible':i!=1,'opacity':43 if i==0 else 100,'mask_kind':'ellipse' if i==0 else 'candidate'} for i,s in enumerate(document['slots'])]
            value=client.put(base+'/layers',json={'expected_revision':value['revision'],'layers':settings}).raise_for_status().json()
            assert state()['layers']['SLOT_01']['opacity']==43 and not state()['layers']['SLOT_02']['visible']
            assert value['layer_previews']['SLOT_02']['url']==preview_before
            exported=client.get(value['export_url']).raise_for_status();output=Image.open(io.BytesIO(exported.content));assert output.size==(96,72) and value['qa']['changed_outside']==0
            (out/'export.png').write_bytes(exported.content)
            mask=Image.new('L',(18,8),255);mask.putpixel((9,4),0);stream=io.BytesIO();mask.save(stream,format='PNG')
            value=client.post(base+'/layers/SLOT_01/mask',files={'image':('mask.png',stream.getvalue(),'image/png')},data={'expected_revision':value['revision']}).raise_for_status().json();assert value['layers']['SLOT_01']['mask_id']
            patch=Image.open(io.BytesIO(client.get(value['layer_previews']['SLOT_01']['url']).raise_for_status().content)).convert('RGBA');assert patch.getpixel((9,4))[3]==0
            assert client.put(base+'/layers',json={'expected_revision':0,'layers':settings}).status_code==409
            with lock:mode['phase']='retry'
            retry=prepare(11);client.post('/api/atlas/jobs/'+retry['job_id']+'/run').raise_for_status();retry=poll(retry['job_id']);assert retry['status']=='partial',retry
            # HTTP 503不能证明上游未接单；必须先明确确认未知结果，不能盲目重试。
            assert retry['groups'][1]['status']=='unknown' and 'HTTP 503' in retry['groups'][1]['error']
            calls_before=len(calls)
            assert client.post('/api/atlas/jobs/'+retry['job_id']+'/retry',json={'group_ids':['group-02']}).status_code==409
            assert len(calls)==calls_before
            client.post('/api/atlas/jobs/'+retry['job_id']+'/retry',json={'group_ids':['group-02'],'acknowledge_uncertain':True}).raise_for_status();retry=poll(retry['job_id']);assert retry['status']=='succeeded' and [g['attempt'] for g in retry['groups']]==[1,2]
            candidates=len(state()['candidates'])
            with lock:mode['phase']='cancel'
            cancelled=prepare(11);client.post('/api/atlas/jobs/'+cancelled['job_id']+'/run').raise_for_status();assert entered.wait(5)
            assert client.post('/api/atlas/jobs/'+cancelled['job_id']+'/cancel').raise_for_status().json()['status']=='cancelled';release.set();time.sleep(1)
            assert len(state()['candidates'])==candidates and poll(cancelled['job_id'])['status']=='cancelled'
            # 新版本接口必须在实际冻结EXE中可用；删除列表不影响活动补丁和导出。
            active_before=state();export_before=client.get(active_before['export_url']).raise_for_status().content
            imported=client.post(base+'/layers/SLOT_01/import',files={'image':('local.png',image.getvalue(),'image/png')},
                                 data={'expected_revision':active_before['revision']}).raise_for_status().json()
            local_vid='local-'+did+'-'+imported['id'];group_vid=job['job_id']+'--group-01'
            versions='/api/atlas/versions'
            deleted=client.post(versions,json={'action':'delete','version_ids':[group_vid]}).raise_for_status().json()
            assert deleted['hidden']==[group_vid] and deleted['can_undo']
            deleted=client.post(versions,json={'action':'delete','version_ids':[local_vid]}).raise_for_status().json()
            assert set(deleted['hidden'])=={group_vid,local_vid}
            restored=client.post(versions,json={'action':'undo'}).raise_for_status().json();assert restored['hidden']==[group_vid]
            cleared=client.post(versions,json={'action':'clear'}).raise_for_status().json()
            assert local_vid in cleared['hidden'] and len(cleared['hidden'])==8,cleared
            with httpx.Client(base_url=client.base_url,cookies=client.cookies,trust_env=False,timeout=20) as reloaded:
                assert reloaded.get(versions).raise_for_status().json()==cleared
                restored=reloaded.post(versions,json={'action':'undo'}).raise_for_status().json();assert restored['hidden']==[group_vid]
            assert state()['active']==active_before['active']
            assert client.get(state()['export_url']).raise_for_status().content==export_before
            assert client.post(versions,json={'action':'undo'}).raise_for_status().json()['hidden']==[]
            # 单框应用也须支持相交蒙版；删除标定与活动层一起撤销/重做。
            stack_doc=client.post('/api/atlas/documents',files={'image':('stack.png',image.getvalue(),'image/png')}).raise_for_status().json()
            stack_doc.update(reviewed=True,slots=[{'slot_id':'SLOT_01','name':'upper','bbox':[10,10,30,30]},
                {'slot_id':'SLOT_02','name':'lower','bbox':[5,5,45,45]},{'slot_id':'SLOT_03','name':'empty','bbox':[60,5,10,10]}])
            stack_doc=client.put('/api/atlas/documents/'+stack_doc['document_id'],json=stack_doc).raise_for_status().json()
            stack_base='/api/atlas/documents/'+stack_doc['document_id']+'/local'
            stack=client.get(stack_base).raise_for_status().json()
            for sid,color,edge in [('SLOT_02','red',45),('SLOT_01','blue',30)]:
                stream=io.BytesIO();Image.new('RGB',(edge,edge),color).save(stream,format='PNG')
                item=client.post(stack_base+'/layers/'+sid+'/import',files={'image':('patch.png',stream.getvalue(),'image/png')},
                    data={'expected_revision':stack['revision']}).raise_for_status().json()
                stack=client.post(stack_base+'/apply',json={'candidate_id':item['id'],'expected_revision':stack['revision']}).raise_for_status().json()
            assert set(stack['active'])=={'SLOT_01','SLOT_02'} and stack['layered']
            pixel=lambda value,xy:Image.open(io.BytesIO(client.get(value['export_url']).raise_for_status().content)).convert('RGB').getpixel(xy)
            assert pixel(stack,(25,25))==(0,0,255)
            stream=io.BytesIO();hole=Image.new('L',(30,30),255);hole.putpixel((15,15),0);hole.save(stream,format='PNG')
            stack=client.post(stack_base+'/layers/SLOT_01/mask',files={'image':('mask.png',stream.getvalue(),'image/png')},data={'expected_revision':stack['revision']}).raise_for_status().json()
            stack=client.put(stack_base+'/layers',json={'expected_revision':stack['revision'],'layers':[{'slot_id':'SLOT_02'},
                {'slot_id':'SLOT_01','opacity':50,'mask_kind':'painted','mask_id':stack['layers']['SLOT_01']['mask_id']},{'slot_id':'SLOT_03'}]}).raise_for_status().json()
            assert pixel(stack,(25,25))==(255,0,0) and pixel(stack,(16,16))==(127,0,128)
            stack_export=client.get(stack['export_url']).raise_for_status().content
            def remove_slot(sid,value,document):
                return client.post(stack_base+'/layers/'+sid+'/delete',json={'expected_revision':value['revision'],'expected_document_version':document['version']}).raise_for_status().json()
            stack=remove_slot('SLOT_03',stack,stack_doc);assert len(stack['document']['slots'])==2
            stack=client.post(stack_base+'/history/undo',json={'expected_revision':stack['revision']}).raise_for_status().json()
            assert len(stack['document']['slots'])==3
            stack=remove_slot('SLOT_01',stack,stack['document']);assert set(stack['active'])=={'SLOT_02'} and pixel(stack,(16,16))==(255,0,0)
            stack=client.post(stack_base+'/history/undo',json={'expected_revision':stack['revision']}).raise_for_status().json()
            assert stack['layers']['SLOT_01']['opacity']==50 and stack['layers']['SLOT_01']['mask_id']
            assert client.get(stack['export_url']).raise_for_status().content==stack_export
            stack=client.post(stack_base+'/history/redo',json={'expected_revision':stack['revision']}).raise_for_status().json()
            assert set(stack['active'])=={'SLOT_02'}
            assert client.post(stack_base+'/layers/SLOT_02/delete',json={'expected_revision':stack['revision'],'expected_document_version':999}).status_code==409
            with httpx.Client(base_url=client.base_url,trust_env=False,timeout=20) as other:
                other.post('/api/account/register',json={'account':'other'+secrets.token_hex(3),'password':secrets.token_urlsafe(20)}).raise_for_status()
                assert other.get('/api/atlas/documents/'+did).status_code==404
                assert other.get(versions).raise_for_status().json()=={'hidden':[],'can_undo':False,'undo_count':0}
            report={'status':'passed','binary':str(binary),'group_sizes':[len(g['slot_ids']) for g in job['groups']],'group_http_images':[c['images'] for c in initial],'real_http_concurrency':initial,'per_slot_candidates':24,'explicit_apply':True,'persistent_layers':True,'mask_upload':True,'retry_attempts':[1,2],'cancel_discards_late_results':True,'stale_revision_blocked':True,'account_isolation':True,'output_size':[96,72],'changed_outside':0,'external_model_calls':0}
            report.update(save_does_not_generate=True,batch_prompt_snapshot=True,preview_patches=24,preview_cache_reused=True,preview_mask_hole=True)
            report.update(version_delete_group_and_local=True,version_clear_all=len(cleared['hidden']),version_undo_persisted=True,
                          version_delete_keeps_active_export=True,version_account_isolation=True)
            report.update(overlap_single_apply=True,annotation_delete_undo_redo=True,delete_preserves_other_layer=True,
                          mask_hole_reveals_lower_layer=True,opacity_composite_pixel=[127,0,128],delete_undo_restores_export=True)
            report.update(http_503_status_preserved=True,uncertain_retry_requires_acknowledgement=True,no_request_before_acknowledgement=True)
            mode['phase']='coherent'
            coherent_doc=client.post('/api/atlas/documents',files={'image':('coherent.png',image.getvalue(),'image/png')}).raise_for_status().json()
            coherent_doc.update(reviewed=True,slots=[{'slot_id':sid,'name':sid,'bbox':box,'z_index':i}
                for i,(sid,box) in enumerate([('SLOT_01',[20,5,14,25]),('SLOT_02',[20,45,14,20])])])
            coherent_doc=client.put('/api/atlas/documents/'+coherent_doc['document_id'],json=coherent_doc).raise_for_status().json()
            coherent_base='/api/atlas/documents/'+coherent_doc['document_id']+'/local'
            for sid in ['SLOT_01','SLOT_02']:
                client.put(coherent_base+'/drafts/'+sid,json={'prompt':'编辑连贯外套','target':'auto','expected_revision':0}).raise_for_status()
            coherent_job=client.post('/api/atlas/jobs/prepare',json={'document_id':coherent_doc['document_id'],'version':coherent_doc['version'],
                'mode':'precise','bindings':{'SLOT_01':[],'SLOT_02':[]},'provider_id':'shiying','model':'gemini-3-pro-image-preview','auto_apply':True}).raise_for_status().json()
            assert coherent_job['groups'][0]['composite_policy']=='coherent-auto-v1'
            assert len(coherent_job['groups'][0]['images'])==3
            client.post('/api/atlas/jobs/'+coherent_job['job_id']+'/run').raise_for_status()
            assert poll(coherent_job['job_id'])['status']=='succeeded'
            coherent_state=client.get(coherent_base).raise_for_status().json()
            assert len(coherent_state['active'])==2
            coherent_output=Image.open(io.BytesIO(client.get(coherent_state['export_url']).raise_for_status().content))
            assert coherent_output.getpixel((30,38))==(82,124,109),'自动连贯结果不能再次被定位框裁断'
            report.update(coherent_auto_scope=True,coherent_anchor_gap_filled=True,coherent_frozen_http_images=3)
            (out/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False))
    except Exception as error:
        (out/'failure.json').write_text(json.dumps({'error':str(error),'model_calls':calls},ensure_ascii=False,indent=2),encoding='utf-8')
        raise
    finally:
        release.set();process.terminate()
        try:process.wait(timeout=15)
        except subprocess.TimeoutExpired:process.kill();process.wait(timeout=5)
        log.close();relay.shutdown();relay.server_close()


if __name__=='__main__':main()
