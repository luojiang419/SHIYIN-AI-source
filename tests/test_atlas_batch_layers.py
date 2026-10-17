"""正式接口验收：真实分组调度与磁盘图层；模型仅在测试内替身。"""
import io
import threading
import time

import numpy as np
from PIL import Image

from tests import test_atlas_local_edits as fixture
from canvas_core.atlas import ai_provider, edit_jobs as jobs, layer_edits as layers
from canvas_core.atlas.edit_contracts import EditSlot
from canvas_core.atlas.submission import write_json


class BatchLayerTests(fixture.LocalEditsTests):
    def setUp(self):
        super().setUp()
        self.client.app.include_router(layers.router, prefix='/api/atlas')
        ai_provider.configure_runtime(capabilities=lambda: {'configured': True, 'generator_available': True, 'generation_model': 'test-model'})

    def tearDown(self):
        deadline=time.monotonic()+5
        while jobs.ACTIVE and time.monotonic()<deadline:
            time.sleep(.02)
        super().tearDown()

    def upload(self, sid, color):
        slot=next(s for s in self.document.slots if s.slot_id==sid)
        data=io.BytesIO();Image.new('RGBA',slot.bbox[2:],color).save(data,format='PNG')
        response=self.client.post(self.base+'/layers/'+sid+'/import',files={'image':('result.png',data.getvalue(),'image/png')},data={'expected_revision':self.request('',method='GET')['revision']})
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def poll_batch(self, jid):
        for _ in range(300):
            response=self.client.get('/api/atlas/jobs/'+jid);self.assertEqual(response.status_code,200,response.text)
            value=response.json()
            if value['status'] not in ('prepared','running'):
                return value
            time.sleep(.01)
        self.fail('分组未完成')

    def prepare_batch(self, count=24, multi=False):
        self.document.slots=[EditSlot(slot_id=f'SLOT_{i+1:02d}',name=f'Area {i+1}',bbox=(2+i%4*23,2+i//4*11,18,8),z_index=i) for i in range(count)]
        write_json(jobs.folder('documents',self.identifier)/'document.json',self.document.model_dump(mode='json'))
        ref='112233aabbcc';path=jobs.folder('references',ref);path.mkdir(parents=True,exist_ok=True);self.original.save(path/'reference.png')
        bindings={s.slot_id:([ref]*6 if multi and i==0 else ref) for i,s in enumerate(self.document.slots)}
        response=self.client.post('/api/atlas/jobs/prepare',json={'document_id':self.identifier,'version':1,'mode':'quick','bindings':bindings})
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def test_real_six_reference_concurrency_retry_and_per_slot_candidates(self):
        self.draft(prompt='移除手上的裙子和腰带')
        job=self.prepare_batch();self.assertEqual([len(g['slot_ids']) for g in job['groups']],[6]*4)
        self.assertEqual([len(g['reference_images']) for g in job['groups']],[6]*4)
        self.assertEqual([len(g['images']) for g in job['groups']],[8]*4)
        intervals=[];lock=threading.Lock();fail_second=True
        def generate(prompt, images, aspect, output, settings=None):
            group=output.parent.name;start=time.monotonic();time.sleep(.09)
            with lock:intervals.append((group,start,time.monotonic()))
            if group=='group-02' and fail_second:
                raise ai_provider.ProviderError('test failure')
            output.mkdir(parents=True)
            source=Image.open(images[0]).convert('RGB');mask=Image.open(output.parent/'allowed.png').convert('L')
            Image.composite(Image.new('RGB',source.size,'#527c6d'),source,mask).save(output/'result.png')
            return output/'result.png'
        ai_provider.configure_runtime(generate=generate)
        self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
        result=self.poll_batch(job['job_id']);self.assertEqual(result['status'],'partial',result)
        self.assertTrue(max(s for _,s,_ in intervals)<min(e for _,_,e in intervals))
        state=self.request('',method='GET');self.assertEqual(len(state['candidates']),18);self.assertEqual(state['active'],{})
        fail_second=False
        response=self.client.post('/api/atlas/jobs/'+job['job_id']+'/retry',json={'group_ids':['group-02']});self.assertEqual(response.status_code,200,response.text)
        result=self.poll_batch(job['job_id']);self.assertEqual(result['status'],'succeeded',result)
        self.assertEqual([g['attempt'] for g in result['groups']],[1,2,1,1])
        state=self.request('',method='GET');self.assertEqual(len(state['candidates']),24)
        first=next(c for c in state['candidates'] if c['slot_id']=='SLOT_01')
        self.assertEqual(first['draft']['prompt'],'移除手上的裙子和腰带')
        self.assertTrue(all(c['draft']['prompt']=='' for c in state['candidates'] if c['slot_id']!='SLOT_01'))
        applied=self.request('/layers/apply',{'expected_revision':state['revision'],'candidate_ids':[c['id'] for c in state['candidates']]})
        self.assertEqual(len(applied['active']),24);self.assertEqual(applied['qa']['changed_outside'],0)
        self.assertEqual(Image.open(io.BytesIO(self.client.get(applied['export_url']).content)).size,(96,72))

    def test_multireference_early_split_and_cancel_discards_late_results(self):
        job=self.prepare_batch(13,multi=True);self.assertEqual([len(g['slot_ids']) for g in job['groups']],[1,6,6])
        self.assertTrue(all(ref['slot_id']=='SLOT_01' for ref in job['groups'][0]['reference_images']))
        copied=self.client.post('/api/atlas/jobs/'+job['job_id']+'/copy-document');self.assertEqual(copied.status_code,200,copied.text)
        state=self.client.get('/api/atlas/documents/'+copied.json()['document_id']+'/local').json()
        self.assertEqual(len(state['drafts']['SLOT_01']['references']),6)
        started=threading.Event();release=threading.Event()
        def generate(prompt,images,aspect,output,settings=None):
            started.set();release.wait(3);output.mkdir(parents=True);Image.open(images[0]).save(output/'result.png');return output/'result.png'
        ai_provider.configure_runtime(generate=generate)
        self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status();self.assertTrue(started.wait(2))
        cancelled=self.client.post('/api/atlas/jobs/'+job['job_id']+'/cancel');self.assertEqual(cancelled.json()['status'],'cancelled');release.set()
        for _ in range(200):
            if 'job:'+job['job_id'] not in jobs.ACTIVE:break
            time.sleep(.01)
        self.assertEqual(self.request('',method='GET')['candidates'],[])
        self.assertEqual(self.poll_batch(job['job_id'])['status'],'cancelled')
        self.assertEqual(self.request('',method='GET')['revision'],0)

    def test_persistent_order_opacity_masks_and_legacy_history(self):
        self.document.slots[1].bbox=(22,18,28,36);self.document.slots[0].protected_boxes=[(24,20,2,2)]
        write_json(jobs.folder('documents',self.identifier)/'document.json',self.document.model_dump(mode='json'))
        first=self.upload('SLOT_01','red');second=self.upload('SLOT_02','blue')
        state=self.request('/layers/apply',{'expected_revision':0,'candidate_ids':[first['id'],second['id']]})
        self.assertEqual(self.exported(state['revision']).getpixel((23,25)),(0,0,255))
        self.assertEqual(self.exported(state['revision']).getpixel((24,20)),self.original.getpixel((24,20)))
        settings=[{'slot_id':'SLOT_02'},{'slot_id':'SLOT_01'}]
        state=self.request('/layers',{'expected_revision':state['revision'],'layers':settings},'PUT')
        self.assertEqual(self.exported(state['revision']).getpixel((23,25)),(255,0,0))
        settings[1]['opacity']=50
        state=self.request('/layers',{'expected_revision':state['revision'],'layers':settings},'PUT')
        pixel=self.exported(state['revision']).getpixel((23,25));self.assertTrue(126<=pixel[0]<=129 and 126<=pixel[2]<=129)
        settings[1]['visible']=False
        state=self.request('/layers',{'expected_revision':state['revision'],'layers':settings},'PUT')
        self.assertEqual(self.exported(state['revision']).getpixel((23,25)),(0,0,255))
        state=self.request('/history/undo',{'expected_revision':state['revision']});self.assertEqual(self.exported(state['revision']).getpixel((23,25)),pixel)
        self.assertEqual(self.request('',method='GET')['layers']['SLOT_01']['opacity'],50)
        mask=Image.new('L',(25,36),255);mask.putpixel((15,13),0);data=io.BytesIO();mask.save(data,format='PNG')
        response=self.client.post(self.base+'/layers/SLOT_01/mask',files={'image':('mask.png',data.getvalue(),'image/png')},data={'expected_revision':state['revision']});self.assertEqual(response.status_code,200,response.text);state=response.json()
        self.assertEqual(self.exported(state['revision']).getpixel((23,25)),(0,0,255))
        self.assertTrue(self.request('',method='GET')['layers']['SLOT_01']['mask_id']);self.assertEqual(state['qa']['changed_outside'],0)
        self.request('/layers',{'expected_revision':0,'layers':settings},'PUT',status=409)
        self.assertEqual(self.request('',method='GET')['revision'],state['revision'])

    def test_import_geometry_staleness_and_transparent_result(self):
        first=self.upload('SLOT_01',(250,0,0,0));state=self.request('/layers/apply',{'expected_revision':0,'candidate_ids':[first['id']]})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),np.asarray(self.original))
        self.draft(prompt='changed after import')
        self.request('/layers/apply',{'expected_revision':state['revision'],'candidate_ids':[first['id']]},status=409)
        self.assertEqual(self.request('',method='GET')['active'],state['active'])

    def test_preview_patch_cache_preserves_masks_and_ignores_opacity(self):
        candidate=self.upload('SLOT_01','red')
        state=self.request('/layers/apply',{'expected_revision':0,'candidate_ids':[candidate['id']]})
        first=state['layer_previews']['SLOT_01']
        patch=Image.open(layers.local.root(self.identifier)/'layer-previews'/first['url'].rsplit('/',1)[-1]).convert('RGBA')
        self.assertEqual(patch.size,tuple(first['context'][2:]))
        self.assertEqual(patch.getpixel((5,5)),(255,0,0,255))
        state=self.request('/layers',{'expected_revision':state['revision'],'layers':[{'slot_id':'SLOT_01','opacity':43}]},'PUT')
        self.assertEqual(state['layer_previews']['SLOT_01']['url'],first['url'])
        state=self.request('/layers',{'expected_revision':state['revision'],'layers':[{'slot_id':'SLOT_01','mask_kind':'ellipse'}]},'PUT')
        second=state['layer_previews']['SLOT_01'];self.assertNotEqual(second['url'],first['url'])
        patch=Image.open(layers.local.root(self.identifier)/'layer-previews'/second['url'].rsplit('/',1)[-1]).convert('RGBA')
        self.assertEqual(patch.getpixel((0,0))[3],0)
        payload=self.client.get('/api/atlas/documents/'+self.identifier).json()
        x,y,w,h=second['context'];payload['slots'][1]['protected_boxes']=[[x+w//2,y+h//2,1,1]]
        self.client.put('/api/atlas/documents/'+self.identifier,json=payload).raise_for_status()
        third=self.request('',method='GET')['layer_previews']['SLOT_01'];self.assertNotEqual(third['url'],second['url'])
        patch=Image.open(layers.local.root(self.identifier)/'layer-previews'/third['url'].rsplit('/',1)[-1]).convert('RGBA')
        self.assertEqual(patch.getpixel((w//2,h//2))[3],0)

    def test_changed_global_protection_recomposes_cached_export_and_history(self):
        candidate=self.upload('SLOT_01','red')
        state=self.request('/layers/apply',{'expected_revision':0,'candidate_ids':[candidate['id']]})
        self.assertEqual(self.exported(state['revision']).getpixel((15,20)),(255,0,0))
        payload=self.client.get('/api/atlas/documents/'+self.identifier).json()
        payload['slots'][1]['protected_boxes']=[[15,20,2,2]]
        result=self.client.put('/api/atlas/documents/'+self.identifier,json=payload)
        self.assertEqual(result.status_code,200,result.text)
        revision=result.json()['local_revision']
        self.assertEqual(self.exported(revision).getpixel((15,20)),self.original.getpixel((15,20)))
        self.assertEqual(self.request('',method='GET')['qa']['changed_outside'],0)
        state=self.request('/history/undo',{'expected_revision':revision})
        self.assertEqual(state['active'],{})
