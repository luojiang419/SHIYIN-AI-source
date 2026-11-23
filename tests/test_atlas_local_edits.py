"""单区接口验收：并发/过期/蒙版/历史/无损；模型桩只用于确定性接口测试。"""
import io
import json
import tempfile
import time
import threading
import unittest
from unittest.mock import patch
from pathlib import Path

import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from canvas_core.atlas import ai_provider, edit_jobs as jobs, local_edits as local
from canvas_core.atlas.edit_contracts import EditDocument, EditSlot
from canvas_core.atlas.submission import write_json


class LocalEditsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.previous_jobs = dict(jobs._runtime)
        self.previous_provider = dict(ai_provider._runtime)
        jobs.configure_runtime(data_root=lambda: self.root, artifact_url=lambda p: '/artifacts/'+p.relative_to(self.root).as_posix(),
                               validate_generation_settings=lambda p,m:{'provider_id':p,'model':m})
        self.identifier = 'aabbcc112233'
        folder = jobs.folder('documents', self.identifier)
        folder.mkdir(parents=True)
        self.original = Image.fromarray(np.random.default_rng(42).integers(0,256,(72,96,3),dtype=np.uint8))
        self.original.save(folder/'original.png')
        self.document = EditDocument(document_id=self.identifier,width=96,height=72,reviewed=True,slots=[
            EditSlot(slot_id='SLOT_01',name='左侧',bbox=(8,12,25,36)),
            EditSlot(slot_id='SLOT_02',name='右侧',bbox=(56,12,28,36)),
        ])
        write_json(folder/'document.json',self.document.model_dump(mode='json'))
        app = FastAPI()
        app.include_router(jobs.router,prefix='/api/atlas')
        app.include_router(local.router,prefix='/api/atlas')
        self.client = TestClient(app)
        self.base = '/api/atlas/documents/'+self.identifier+'/local'
        self.calls=[]

        def generate(prompt, images, aspect, output, settings=None):
            self.calls.append({'prompt':prompt,'images':images,'settings':settings})
            output.mkdir(parents=True)
            source=Image.open(images[0]).convert('RGB')
            guide=Image.open(images[1]).convert('L')
            # 编辑导向来自真正提交的白色蒙版，不读取测试选区常量。
            candidate=Image.composite(Image.new('RGB',source.size,'#6c8f42'),source,guide)
            path=output/'generated.png'
            candidate.save(path)
            return path
        ai_provider.configure_runtime(generate=generate)

    def tearDown(self):
        self.client.close()
        jobs._runtime.clear();jobs._runtime.update(self.previous_jobs)
        ai_provider._runtime.clear();ai_provider._runtime.update(self.previous_provider)
        self.temp.cleanup()

    def request(self,path,body=None,method='POST',status=200):
        response=self.client.request(method,self.base+path,json=body)
        self.assertEqual(response.status_code,status,response.text)
        return response.json() if response.headers.get('content-type','').startswith('application/json') else response

    def draft(self,sid='SLOT_01',revision=0,**fields):
        return self.request('/drafts/'+sid,{'prompt':'只修改此处颜色','target':'region','expected_revision':revision,**fields},'PUT')

    def poll(self,kind,identifier):
        for _ in range(200):
            result=self.request('/'+kind+'/'+identifier,method='GET')
            if result['status'] in ('succeeded','failed','unknown'):
                return result
            time.sleep(.01)
        self.fail('后台任务未在测试时间内结束')

    def candidate(self,sid='SLOT_01',draft=None,mask=None,auto_apply=False):
        draft=draft or self.draft(sid)
        if mask is None:
            pending=self.request('/masks',{'slot_id':sid,'draft_revision':draft['revision']})
            mask=self.poll('masks',pending['id'])
            self.assertEqual(mask['status'],'succeeded',mask)
        pending=self.request('/candidates',{'slot_id':sid,'draft_revision':draft['revision'],'mask_id':mask['id'],'auto_apply':auto_apply})
        result=self.poll('candidates',pending['id'])
        self.assertEqual(result['status'],'succeeded',result)
        return result

    def apply(self,candidate,revision):
        return self.request('/apply',{'candidate_id':candidate['id'],'expected_revision':revision})

    def exported(self,revision):
        response=self.request('/export?revision='+str(revision),method='GET')
        return Image.open(io.BytesIO(response.content)).convert('RGB')

    def test_two_regions_replacement_history_and_disk_reload(self):
        one=self.candidate()
        state=self.apply(one,0)
        once=np.asarray(self.exported(state['revision']))
        state=self.apply(one,state['revision'])
        self.assertEqual(state['revision'],1,'同一有效候选重复应用不产生新历史')
        two=self.candidate('SLOT_02')
        state=self.apply(two,state['revision'])
        both=np.asarray(self.exported(state['revision']))
        mask=np.asarray(Image.open(local.asset(self.identifier,'candidates',one['id'])/'mask.png'))>0
        np.testing.assert_array_equal(once[mask],both[mask])
        state=self.request('/history/undo',{'expected_revision':state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),once)
        state=self.request('/history/redo',{'expected_revision':state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),both)
        reloaded=self.request('',method='GET')
        self.assertEqual(reloaded['active'],state['active'])
        self.assertEqual(reloaded['qa']['changed_outside'],0)
        np.testing.assert_array_equal(np.asarray(Image.open(jobs.folder('documents',self.identifier)/'original.png')),np.asarray(self.original))

    def test_automatic_display_replaces_result_and_supports_pixel_exact_undo_redo(self):
        one=self.candidate(auto_apply=True)
        state=self.request('',method='GET');first=np.asarray(self.exported(state['revision']))
        self.assertEqual(state['active'],{'SLOT_01':one['id']})
        self.assertEqual(one['activation_state'],'displayed')
        original_generate=ai_provider._runtime['generate']
        def red(prompt,images,aspect,output,settings=None):
            path=original_generate(prompt,images,aspect,output,settings)
            picture=Image.open(path).convert('RGB');guide=Image.open(images[1]).convert('L')
            Image.composite(Image.new('RGB',picture.size,'red'),picture,guide).save(path)
            return path
        ai_provider.configure_runtime(generate=red)
        two=self.candidate(draft=self.draft(revision=1,prompt='改成红色'),auto_apply=True)
        state=self.request('',method='GET');second=np.asarray(self.exported(state['revision']))
        self.assertEqual(state['active']['SLOT_01'],two['id'])
        self.assertFalse(np.array_equal(first,second))
        state=self.request('/history/undo',{'expected_revision':state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),first)
        state=self.request('/history/redo',{'expected_revision':state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),second)
        self.assertEqual(len(self.calls),2)

    def test_concurrent_automatic_regions_merge_without_revision_conflicts(self):
        requests=[]
        for sid in ['SLOT_01','SLOT_02']:
            draft=self.draft(sid)
            mask=self.poll('masks',self.request('/masks',{'slot_id':sid,'draft_revision':draft['revision']})['id'])
            requests.append({'slot_id':sid,'draft_revision':draft['revision'],'mask_id':mask['id'],'auto_apply':True})
        barrier=threading.Barrier(2);generate=ai_provider._runtime['generate']
        def concurrent(*args,**kwargs):barrier.wait(timeout=5);return generate(*args,**kwargs)
        ai_provider.configure_runtime(generate=concurrent)
        ids=[self.request('/candidates',body)['id'] for body in requests]
        results=[self.poll('candidates',cid) for cid in ids]
        self.assertTrue(all(c['activation_state']=='displayed' for c in results),results)
        state=self.request('',method='GET')
        self.assertEqual(len(state['active']),2)
        self.assertEqual(state['qa']['changed_outside'],0)

    def test_preparing_group_package_does_not_interrupt_automatic_display(self):
        entered=threading.Event();release=threading.Event();generate=ai_provider._runtime['generate']
        def delayed(*args,**kwargs):entered.set();release.wait(5);return generate(*args,**kwargs)
        ai_provider.configure_runtime(generate=delayed)
        draft=self.draft();mask=self.poll('masks',self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})['id'])
        pending=self.request('/candidates',{'slot_id':'SLOT_01','draft_revision':draft['revision'],'mask_id':mask['id'],'auto_apply':True})
        try:
            self.assertTrue(entered.wait(5))
            response=self.client.post('/api/atlas/jobs/prepare',json={'document_id':self.identifier,'version':1,'mode':'quick',
                'bindings':{'SLOT_01':[]},'auto_apply':True})
            self.assertEqual(response.status_code,200,response.text)
        finally:release.set()
        result=self.poll('candidates',pending['id'])
        self.assertEqual(result['activation_state'],'displayed',result)
        self.assertEqual(self.request('',method='GET')['active']['SLOT_01'],pending['id'])

    def test_submitted_newer_group_prevents_older_local_result_from_taking_over(self):
        entered=threading.Event();release=threading.Event();generate=ai_provider._runtime['generate']
        def delayed(*args,**kwargs):entered.set();release.wait(5);return generate(*args,**kwargs)
        ai_provider.configure_runtime(generate=delayed,capabilities=lambda:{'configured':True,'generator_available':True,'generation_model':'test-model'})
        draft=self.draft();mask=self.poll('masks',self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})['id'])
        pending=self.request('/candidates',{'slot_id':'SLOT_01','draft_revision':draft['revision'],'mask_id':mask['id'],'auto_apply':True})
        try:
            self.assertTrue(entered.wait(5))
            response=self.client.post('/api/atlas/jobs/prepare',json={'document_id':self.identifier,'version':1,'mode':'quick',
                'bindings':{'SLOT_01':[]},'auto_apply':True})
            self.assertEqual(response.status_code,200,response.text)
            job=response.json();self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
        finally:release.set()
        result=self.poll('candidates',pending['id'])
        self.assertEqual(result['activation_state'],'superseded',result)
        for _ in range(200):
            status=self.client.get('/api/atlas/jobs/'+job['job_id']).raise_for_status().json()
            if status['status'] not in ('prepared','running'):break
            time.sleep(.01)
        self.assertEqual(status['status'],'succeeded',status)
        self.assertNotEqual(self.request('',method='GET')['active']['SLOT_01'],pending['id'])

    def test_automatic_display_does_not_override_changed_geometry(self):
        generate=ai_provider._runtime['generate']
        def moved(*args,**kwargs):
            path=generate(*args,**kwargs)
            document=self.document.model_dump(mode='json');document['slots'][0]['bbox'][0]+=1
            write_json(jobs.folder('documents',self.identifier)/'document.json',document)
            return path
        ai_provider.configure_runtime(generate=moved)
        result=self.candidate(auto_apply=True)
        self.assertEqual(result['activation_state'],'stale')
        self.assertTrue(result['stale']);self.assertEqual(self.request('',method='GET')['active'],{})

    def test_automatic_display_failure_keeps_generated_version_without_retry(self):
        with patch.object(local,'compose',side_effect=OSError('测试合成写入失败')):
            result=self.candidate(auto_apply=True)
        self.assertEqual(result['status'],'succeeded')
        self.assertEqual(result['activation_state'],'failed')
        self.assertTrue(result['preview_url']);self.assertEqual(len(self.calls),1)
        self.assertEqual(self.request('',method='GET')['active'],{})
        self.assertEqual(self.apply(result,0)['active']['SLOT_01'],result['id'])

    def test_ready_component_model_loading_does_not_advertise_component_test(self):
        draft=self.draft(prompt='裤子改成白色',target='pants')
        started=threading.Event();release=threading.Event()
        def prepare(*,progress=None):
            started.set()
            if not release.wait(5):raise ValueError('测试超时')
            raise ValueError('实际模型加载失败，尚未提交生图')
        try:
            with (patch.object(local.local_masks,'prepare_model',side_effect=prepare),
                  patch.object(ai_provider,'analyze') as analyze):
                pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
                self.assertTrue(started.wait(5))
                running=self.request('/masks/'+pending['id'],method='GET')
                self.assertEqual(running['phase'],'loading_model')
                self.assertNotIn('component',running)
                analyze.assert_not_called()
                release.set()
                self.assertEqual(self.poll('masks',pending['id'])['status'],'failed')
        finally:
            release.set()

    def test_missing_component_prepares_before_locator_and_exposes_progress(self):
        draft=self.draft(prompt='裤子改成白色',target='pants')
        started=threading.Event();release=threading.Event()
        def prepare(*, progress=None):
            self.assertTrue(callable(progress))
            progress('preparing_component')
            started.set()
            if not release.wait(5):raise ValueError('测试准备超时')
            raise ValueError('组件下载失败：磁盘空间不足；尚未提交生图')
        try:
            with (patch.object(local.local_masks,'prepare_model',side_effect=prepare),
                  patch.object(local.local_masks,'installation_status',return_value={'state':'downloading','progress':.5,'total_bytes':100}),
                  patch.object(ai_provider,'analyze') as analyze):
                pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
                self.assertTrue(started.wait(5))
                running=self.request('/masks/'+pending['id'],method='GET')
                self.assertEqual(running['phase'],'preparing_component')
                self.assertEqual(running['component']['progress'],.5)
                analyze.assert_not_called()
                release.set()
                failed=self.poll('masks',pending['id'])
                self.assertEqual(failed['status'],'failed')
                self.assertIn('磁盘空间不足',failed['error'])
                analyze.assert_not_called()
                self.assertEqual(self.calls,[])
                self.assertEqual(self.request('',method='GET')['active'],{})
        finally:
            release.set()

    def test_busy_analysis_keeps_reason_and_recovery_without_generating(self):
        draft=self.draft(prompt='裤子改成白色',target='pants')
        with (patch.object(local.local_masks,'prepare_model'),
              patch.object(ai_provider,'analyze',side_effect=ai_provider.ProviderError('视觉定位服务当前繁忙（HTTP 429）；尚未提交生图',code='analysis_busy')) as analyze):
            pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
            failed=self.poll('masks',pending['id'])
        self.assertEqual(failed['status'],'failed')
        self.assertEqual(failed['error_code'],'analysis_busy')
        self.assertIn('429',failed['error'])
        analyze.assert_called_once()
        self.assertEqual(self.calls,[])
        self.assertEqual(self.request('',method='GET')['drafts']['SLOT_01']['prompt'],'裤子改成白色')

    def test_missing_assistant_skips_download_and_manual_region_still_works(self):
        draft=self.draft(prompt='裤子改成白色',target='pants')
        with (patch.object(ai_provider,'capabilities',return_value={'analysis_configured':False}),
              patch.object(local.local_masks,'prepare_model') as prepare,
              patch.object(ai_provider,'analyze') as analyze):
            pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
            failed=self.poll('masks',pending['id'])
            self.assertEqual(failed['error_code'],'analysis_auth')
            self.assertEqual(failed['phase'],'locating')
            draft=self.draft(prompt='裤子改成白色',target='region',revision=draft['revision'])
            pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
            manual=self.poll('masks',pending['id'])
            self.assertEqual(manual['status'],'succeeded')
            prepare.assert_not_called();analyze.assert_not_called()
        self.assertEqual(self.calls,[])

    def test_current_refinement_preserves_previous_pixels_outside_smaller_manual_mask(self):
        first=self.candidate();state=self.apply(first,0)
        previous=np.asarray(self.exported(state['revision']))
        draft=self.draft(revision=1,source_mode='current')
        pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
        mask=self.poll('masks',pending['id'])
        smaller=Image.new('L',self.original.size);ImageDraw.Draw(smaller).rectangle((12,22,20,30),fill=255)
        data=io.BytesIO();smaller.save(data,format='PNG')
        response=self.client.post(self.base+'/masks/'+mask['id']+'/paint',files={'image':('mask.png',data.getvalue(),'image/png')})
        self.assertEqual(response.status_code,200,response.text)
        mask=response.json();draft=self.request('',method='GET')['drafts']['SLOT_01']
        second=self.candidate(draft=draft,mask=mask);state=self.apply(second,state['revision'])
        actual=np.asarray(self.exported(state['revision']))
        np.testing.assert_array_equal(actual[np.asarray(smaller)==0],previous[np.asarray(smaller)==0])
        np.testing.assert_array_equal(actual,np.asarray(Image.open(local.asset(self.identifier,'candidates',second['id'])/'preview.png')))

    def test_current_same_target_reuses_confirmed_mask_without_new_locator(self):
        draft=self.draft(prompt='裤子改白色',target='pants')
        locator={'box_2d':[100,100,900,900],'positive_points':[[500,500]],'negative_points':[],'confidence':.9}
        outline=Image.new('L',self.original.size);ImageDraw.Draw(outline).rectangle((12,20,27,43),fill=255)
        with (patch.object(local.local_masks,'prepare_model'),patch.object(ai_provider,'analyze',return_value=locator),
              patch.object(local.local_masks,'source_mask',return_value=outline),
              patch.object(local.local_masks,'candidate_mask',side_effect=lambda source,candidate,bbox,mask,*args:mask)):
            first=self.candidate(draft=draft);state=self.apply(first,0)
        draft=self.draft(revision=draft['revision'],prompt='裤子改灰色',target='pants',source_mode='current')
        with patch.object(ai_provider,'analyze') as analyze,patch.object(local.local_masks,'prepare_model') as prepare:
            pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
            mask=self.poll('masks',pending['id'])
            self.assertEqual(mask['status'],'succeeded');self.assertEqual(mask['reused_mask_id'],first['mask_id'])
            analyze.assert_not_called();prepare.assert_not_called()

    def test_failed_locator_preserves_draft_and_can_recover_without_generating(self):
        draft=self.draft(prompt='裤子改成白色',target='auto')
        invalid={'box_2d':[300,200,900,800],'positive_points':[[50,50]],'confidence':.95}
        with (patch.object(local.local_masks,'prepare_model'),
              patch.object(ai_provider,'analyze',return_value=invalid) as analyze):
            pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
            failed=self.poll('masks',pending['id'])
        self.assertEqual(failed['status'],'failed')
        self.assertEqual(failed['error_code'],'locator_invalid')
        self.assertIn('目标框外',failed['error_reason'])
        self.assertIn('response_schema',analyze.call_args.kwargs)
        saved=json.loads((local.asset(self.identifier,'masks',pending['id'])/'locator-response.json').read_text(encoding='utf8'))
        self.assertEqual(saved,invalid)
        state=self.request('',method='GET')
        self.assertEqual(state['drafts']['SLOT_01']['prompt'],'裤子改成白色')
        self.assertEqual(state['active'],{})
        self.assertEqual(self.calls,[])

        # 用户明确切换范围即可预览并精修，不再请求视觉，也不提交生图。
        draft=self.draft(revision=draft['revision'],prompt='裤子改成白色',target='region')
        with patch.object(ai_provider,'analyze') as analyze:
            pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
            recovered=self.poll('masks',pending['id'])
        self.assertEqual(recovered['status'],'succeeded')
        analyze.assert_not_called()
        self.assertEqual(self.calls,[])

    def test_edge_recompose_preserves_old_candidate_and_never_calls_models(self):
        candidate=self.candidate()
        folder=local.asset(self.identifier,'candidates',candidate['id'])
        snapshot=jobs.read(folder/'status.json');snapshot.update(target='pants',manual=False)
        write_json(folder/'status.json',snapshot)
        old_preview=(folder/'preview.png').read_bytes()
        # 用户改变过标定框：允许修复旧预览，但新副本仍必须保持过期保护。
        document=self.document.model_dump(mode='json');document['slots'][0]['bbox']=[9,12,24,36]
        write_json(jobs.folder('documents',self.identifier)/'document.json',document)
        with (patch.object(ai_provider,'generate',side_effect=AssertionError('不应生图')),
              patch.object(local.local_masks,'segment',side_effect=AssertionError('不应重新识别'))):
            pending=self.request('/candidates/'+candidate['id']+'/refine-edge')
            refined=self.poll('candidates',pending['id'])
            repeated=self.request('/candidates/'+candidate['id']+'/refine-edge')
        self.assertEqual(refined['status'],'succeeded',refined)
        self.assertEqual(refined['additional_generation_calls'],0)
        self.assertEqual(refined['parent_candidate_id'],candidate['id'])
        self.assertEqual(refined['edge_policy'],local.local_masks.EDGE_POLICY)
        self.assertTrue(refined['stale'])
        self.assertEqual(repeated['id'],refined['id'])
        self.assertEqual((folder/'preview.png').read_bytes(),old_preview)
        self.assertEqual(self.request('',method='GET')['active'],{})
        self.request('/apply',{'candidate_id':refined['id'],'expected_revision':0},status=409)
        self.assertEqual(len(self.calls),1)
        # 手绘不能通过边缘修复绕过原来的精确范围。
        snapshot['manual']=True;write_json(folder/'status.json',snapshot)
        self.request('/candidates/'+candidate['id']+'/refine-edge',status=400)

    def test_reject_stale_draft_source_geometry_and_concurrent_apply(self):
        candidate=self.candidate()
        self.draft(revision=1,prompt='改成另一个颜色')
        self.request('/apply',{'candidate_id':candidate['id'],'expected_revision':0},status=409)
        current=self.candidate(draft=self.draft(revision=2,prompt='改成另一个颜色'))
        state=self.apply(current,0)
        self.request('/revert/SLOT_01',{'expected_revision':0},status=409)
        payload=self.document.model_dump(mode='json');payload['slots'][0]['bbox']=[9,12,25,36]
        response=self.client.put('/api/atlas/documents/'+self.identifier,json=payload)
        self.assertEqual(response.status_code,409)
        state=self.request('/revert/SLOT_01',{'expected_revision':state['revision']})
        response=self.client.put('/api/atlas/documents/'+self.identifier,json=payload)
        self.assertEqual(response.status_code,200,response.text)
        self.request('/apply',{'candidate_id':current['id'],'expected_revision':state['revision']},status=409)

    def test_manual_mask_clips_to_bbox_and_preserves_holes(self):
        draft=self.draft()
        pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
        mask=self.poll('masks',pending['id'])
        painted=Image.new('L',(96,72),255)
        ImageDraw.Draw(painted).rectangle((16,20,24,31),fill=0)
        buffer=io.BytesIO();painted.save(buffer,format='PNG')
        response=self.client.post(self.base+'/masks/'+mask['id']+'/paint',files={'image':('mask.png',buffer.getvalue(),'image/png')})
        self.assertEqual(response.status_code,200,response.text)
        manual=response.json()
        draft['revision']=manual['draft_revision']
        candidate=self.candidate(draft=draft,mask=manual)
        state=self.apply(candidate,0)
        result=np.asarray(self.exported(state['revision']))
        expected=np.asarray(self.original)
        np.testing.assert_array_equal(result[20:32,16:25],expected[20:32,16:25])
        np.testing.assert_array_equal(result[:12],expected[:12])
        self.assertTrue(manual['manual'])
        restored=self.request('',method='GET')['masks']['SLOT_01']
        self.assertEqual(restored['id'],manual['id'])
        self.assertTrue(restored['manual'])

    def test_changed_geometry_invalidates_saved_mask_before_generation_and_new_mask_recovers(self):
        draft=self.draft(prompt='戴着墨镜')
        pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
        mask=self.poll('masks',pending['id'])
        for change in [{'bbox':[9,12,25,36]}, {'bbox':[9,12,24,35]}, {'protected_boxes':[[12,16,3,4]]}]:
            with self.subTest(change=change):
                document=jobs.get_document(self.identifier).model_dump(mode='json')
                document['slots'][0].update(change)
                response=self.client.put('/api/atlas/documents/'+self.identifier,json=document)
                self.assertEqual(response.status_code,200,response.text)
                self.assertNotIn('SLOT_01',self.request('',method='GET')['masks'])
                before=len(self.calls)
                self.request('/candidates',{'slot_id':'SLOT_01','draft_revision':draft['revision'],'mask_id':mask['id']},status=409)
                self.assertEqual(len(self.calls),before)
                pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
                mask=self.poll('masks',pending['id'])
                self.candidate(draft=draft,mask=mask)
                self.assertEqual(len(self.calls),before+1)

    def test_alignment_difference_is_information_and_does_not_change_active_pixels(self):
        ready=self.candidate();state=self.apply(ready,0)
        before=np.asarray(self.exported(state['revision']))
        draft=self.draft(revision=1,prompt='戴着墨镜')
        pending=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
        mask=self.poll('masks',pending['id'])
        with patch.object(jobs,'group_alignment',return_value={'passed':False,'max_drift_px':50,'tolerance_px':3}):
            pending=self.request('/candidates',{'slot_id':'SLOT_01','draft_revision':draft['revision'],'mask_id':mask['id']})
            result=self.poll('candidates',pending['id'])
        self.assertEqual(result['status'],'succeeded',result)
        self.assertTrue(result['alignment_warning'])
        self.assertTrue(result['preview_url'])
        self.assertNotIn('failure_stage',result)
        self.assertFalse(result['can_realign'])
        self.assertEqual(result['alignment_policy'],'display-generated-v1')
        self.assertEqual(self.request('',method='GET')['active'],state['active'])
        np.testing.assert_array_equal(before,np.asarray(self.exported(state['revision'])))
        state=self.apply(result,state['revision'])
        self.assertEqual(state['active']['SLOT_01'],result['id'])
        self.assertEqual(state['qa']['changed_outside'],0)

    def shifted_candidate(self, offset=5):
        import cv2
        self.original = Image.fromarray(np.random.default_rng(17).integers(0,256,(540,680,3),dtype=np.uint8))
        self.original.save(jobs.folder('documents',self.identifier)/'original.png')
        document=self.document.model_dump(mode='json')
        document.update(width=680,height=540,slots=[{'slot_id':'SLOT_01','name':'目标','bbox':[180,140,280,240]}])
        write_json(jobs.folder('documents',self.identifier)/'document.json',document)
        def generate(_prompt, images, _aspect, output, _settings=None):
            self.calls.append('generate')
            output.mkdir(parents=True)
            source=Image.open(images[0]).convert('RGB')
            guide=Image.open(images[1]).convert('L')
            candidate=Image.composite(Image.new('RGB',source.size,'#6c8f42'),source,guide)
            shifted=cv2.warpAffine(np.asarray(candidate),np.float32([[1,0,offset],[0,1,0]]),source.size)
            path=output/'generated.png';Image.fromarray(shifted).save(path)
            return path
        ai_provider.configure_runtime(generate=generate)
        draft=self.draft()
        mask=self.poll('masks',self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})['id'])
        pending=self.request('/candidates',{'slot_id':'SLOT_01','draft_revision':draft['revision'],'mask_id':mask['id']})
        result=self.poll('candidates',pending['id'])
        self.assertEqual(result['status'],'succeeded',result)
        return result

    def test_legacy_alignment_failure_restores_existing_result_without_models(self):
        result=self.shifted_candidate()
        out=local.asset(self.identifier,'candidates',result['id'])
        snapshot=jobs.read(out/'status.json')
        snapshot.update(status='failed',failure_stage='alignment',error='旧版位置校验失败')
        snapshot.pop('context',None);snapshot.pop('alignment_policy',None)
        write_json(out/'status.json',snapshot);(out/'preview.png').unlink()
        old_color=(out/'color.png').read_bytes()
        with (patch.object(ai_provider,'generate',side_effect=AssertionError('不应生图')),
              patch.object(local.local_masks,'segment',side_effect=AssertionError('不应识别'))):
            restored=self.request('/candidates/'+result['id'],method='GET')
        self.assertEqual(restored['status'],'succeeded',restored)
        self.assertEqual(restored['previous_alignment_failure']['error'],'旧版位置校验失败')
        self.assertEqual((out/'color.png').read_bytes(),old_color)
        self.assertTrue((out/'preview.png').is_file())
        self.assertEqual(self.request('',method='GET')['active'],{})
        self.assertEqual(len(self.calls),1)
        # 预览恢复不放宽实际改框/改草稿的过期合同。
        path=jobs.folder('documents',self.identifier)/'document.json';document=jobs.read(path)
        moved=json.loads(json.dumps(document));moved['slots'][0]['bbox'][0]+=1;write_json(path,moved)
        self.assertTrue(self.request('/candidates/'+result['id'],method='GET')['stale'])
        self.request('/apply',{'candidate_id':result['id'],'expected_revision':0},status=409)
        write_json(path,document)
        state=self.apply(restored,0)
        self.assertEqual(state['qa']['changed_outside'],0)

    def test_large_generated_drift_is_displayed_and_can_be_applied(self):
        result=self.shifted_candidate(offset=14)
        self.assertFalse(result['alignment']['passed'])
        self.assertTrue(result['alignment_warning'])
        self.assertFalse(result['can_realign'])
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.request('',method='GET')['active'],{})
        state=self.apply(result,0)
        self.assertEqual(state['active']['SLOT_01'],result['id'])
        self.assertEqual(state['qa']['changed_outside'],0)
        # 未自动扭曲生成图：保存的颜色直接来自服务商返回。
        out=local.asset(self.identifier,'candidates',result['id'])
        self.assertFalse((out/'unaligned-color.png').exists())

    def test_alignment_detector_error_does_not_hide_generated_image(self):
        with patch.object(jobs,'group_alignment',side_effect=RuntimeError('测试特征检测异常')):
            result=self.candidate()
        self.assertEqual(result['alignment']['check'],'unavailable')
        self.assertTrue(result['alignment_warning'])
        self.assertEqual(self.apply(result,0)['active']['SLOT_01'],result['id'])

    def test_generated_shape_check_uses_confirmed_mask_without_blocking(self):
        with patch.object(local.local_masks,'candidate_mask',side_effect=ValueError('轮廓变化过大')):
            result=self.candidate()
        self.assertTrue(result['mask_warning'])
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.apply(result,0)['qa']['changed_outside'],0)

    def test_multi_reference_order_and_no_automatic_application(self):
        ids=[]
        for color in ('red','blue'):
            buffer=io.BytesIO();Image.new('RGB',(8,8),color).save(buffer,format='PNG')
            response=self.client.post('/api/atlas/references',files={'image':('ref.png',buffer.getvalue(),'image/png')})
            self.assertEqual(response.status_code,200,response.text)
            ids.append(response.json()['reference_id'])
        self.candidate(draft=self.draft(references=ids))
        self.assertEqual([p.parent.name for p in self.calls[0]['images'][2:]],ids)
        self.assertEqual(self.request('',method='GET')['active'],{})

    def test_failed_unknown_generation_never_changes_active_patch(self):
        ready=self.candidate();state=self.apply(ready,0)
        before=np.asarray(self.exported(state['revision']))
        def fail(*_args,**_kwargs):
            raise ai_provider.ProviderError('结果未知',uncertain=True)
        ai_provider.configure_runtime(generate=fail)
        draft=self.draft(revision=1,prompt='再修改一次')
        mask_job=self.request('/masks',{'slot_id':'SLOT_01','draft_revision':draft['revision']})
        mask=self.poll('masks',mask_job['id'])
        pending=self.request('/candidates',{'slot_id':'SLOT_01','draft_revision':draft['revision'],'mask_id':mask['id'],'auto_apply':True})
        result=self.poll('candidates',pending['id'])
        self.assertEqual(result['status'],'unknown')
        self.assertEqual(result['failure_stage'],'provider')
        self.request('/apply',{'candidate_id':result['id'],'expected_revision':state['revision']},status=409)
        np.testing.assert_array_equal(before,np.asarray(self.exported(state['revision'])))

    def test_refinement_rejects_changed_base_patch_revision(self):
        draft=self.draft(source_mode='current')
        right=self.candidate(draft=draft)
        left=self.candidate('SLOT_02')
        state=self.apply(left,0)
        self.request('/apply',{'candidate_id':right['id'],'expected_revision':state['revision']},status=409)

    def test_painting_invalidates_earlier_candidates(self):
        candidate=self.candidate()
        response=self.client.post(self.base+'/masks/'+candidate['mask_id']+'/paint',
                                  files={'image':('mask.png',(local.asset(self.identifier,'masks',candidate['mask_id'])/'mask.png').read_bytes(),'image/png')})
        self.assertEqual(response.status_code,200,response.text)
        self.assertEqual(response.json()['draft_revision'],2)
        stale=self.request('/candidates/'+candidate['id'],method='GET')
        self.assertTrue(stale['stale'])
        self.request('/apply',{'candidate_id':candidate['id'],'expected_revision':0},status=409)

    def test_single_region_apply_composites_overlapping_masks(self):
        document=self.document.model_copy(deep=True)
        document.slots[1].bbox=(22,18,28,36)
        write_json(jobs.folder('documents',self.identifier)/'document.json',document.model_dump(mode='json'))
        first=self.candidate()
        second=self.candidate('SLOT_02')
        state=self.apply(first,0)
        before=np.asarray(self.exported(state['revision']))
        state=self.apply(second,state['revision'])
        self.assertEqual(state['active'],{'SLOT_01':first['id'],'SLOT_02':second['id']})
        self.assertTrue(state['layered']);self.assertEqual(state['qa']['changed_outside'],0)
        alpha=np.asarray(Image.open(local.asset(self.identifier,'candidates',second['id'])/'alpha.png'))>0
        np.testing.assert_array_equal(before[~alpha],np.asarray(self.exported(state['revision']))[~alpha])

    def test_source_pixel_change_rejects_old_patch_state(self):
        candidate=self.candidate();self.apply(candidate,0)
        changed=self.original.copy();changed.putpixel((0,0),(1,2,3))
        changed.save(jobs.folder('documents',self.identifier)/'original.png')
        self.request('',method='GET',status=409)

    def test_version_delete_undo_survives_reload_and_keeps_active_pixels(self):
        candidate=self.candidate();state=self.apply(candidate,0)
        before=np.asarray(self.exported(state['revision']))
        vid='local-'+self.identifier+'-'+candidate['id']
        endpoint='/api/atlas/versions'
        deleted=self.client.post(endpoint,json={'action':'delete','version_ids':[vid]}).json()
        self.assertEqual(deleted['hidden'],[vid]);self.assertTrue(deleted['can_undo'])
        self.assertEqual(self.client.get(endpoint).json(),deleted)
        self.assertEqual(self.request('',method='GET')['active'],state['active'])
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),before)
        restored=self.client.post(endpoint,json={'action':'undo'}).json()
        self.assertEqual(restored['hidden'],[]);self.assertFalse(restored['can_undo'])
        self.assertTrue((local.asset(self.identifier,'candidates',candidate['id'])/'preview.png').exists())

    def test_clear_versions_covers_all_groups_and_more_than_one_page(self):
        endpoint='/api/atlas/versions'
        # 不生成图片的记录夹具，覆盖超过前端240项上限、单组删除与账号隔离。
        for i in range(245):
            cid=f'{i:012x}';path=local.asset(self.identifier,'candidates',cid);path.mkdir(parents=True)
            write_json(path/'status.json',{'id':cid,'status':'failed'})
        jid='abcdef123456';path=jobs.folder('jobs',jid);path.mkdir(parents=True)
        write_json(path/'job.json',{'job_id':jid,'document_id':self.identifier,'slot_snapshots':{'SLOT_01':{}},
                                 'status':'running','groups':[{'group_id':'group-01','status':'succeeded'},
                                                            {'group_id':'group-02','status':'prepared'}]})
        first=jid+'--group-01';second=jid+'--group-02'
        deleted=self.client.post(endpoint,json={'action':'delete','version_ids':[first]}).json()
        self.assertEqual(deleted['hidden'],[first])
        cleared=self.client.post(endpoint,json={'action':'clear'}).json()
        self.assertEqual(len(cleared['hidden']),247);self.assertIn(second,cleared['hidden'])
        self.assertEqual(cleared['undo_count'],246)
        unchanged=self.client.post(endpoint,json={'action':'clear'}).json()
        self.assertEqual(unchanged,cleared,'空清理不应覆盖撤回记录')
        restored=self.client.post(endpoint,json={'action':'undo'}).json()
        self.assertEqual(restored['hidden'],[first])
        with patch.dict(jobs._runtime,{'data_root':lambda:self.root/'other-account'}):
            self.assertEqual(self.client.get(endpoint).json()['hidden'],[])
        self.assertEqual(self.client.post(endpoint,json={'action':'undo'}).json()['hidden'],[])
        self.assertEqual(self.client.post(endpoint,json={'action':'delete','version_ids':[{}]}).status_code,400)


if __name__=='__main__':
    unittest.main()
