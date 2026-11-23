"""正式接口验收：真实分组调度与磁盘图层；模型仅在测试内替身。"""
import io
import threading
import time
import copy
from unittest.mock import patch

import numpy as np
from PIL import Image

from tests import test_atlas_local_edits as fixture
from canvas_core.atlas import ai_provider, edit_jobs as jobs, layer_edits as layers, local_edits as local
from canvas_core.atlas.edit_contracts import EditDocument, EditSlot
from canvas_core.atlas.submission import write_json


class BatchLayerTests(fixture.LocalEditsTests):
    def test_auto_reconstruction_bridges_anchor_gap_and_keeps_layers_consistent(self):
        self.document.slots[0].bbox = (20, 5, 14, 25)
        self.document.slots[1].bbox = (20, 45, 14, 20)
        self.document.slots[0].protected_boxes = [(25, 36, 2, 2)]
        write_json(jobs.folder('documents', self.identifier)/'document.json', self.document.model_dump(mode='json'))
        for sid in ('SLOT_01', 'SLOT_02'):
            self.draft(sid, prompt='将此处改为连贯的黑色大衣', target='auto')
        job = self.client.post('/api/atlas/jobs/prepare', json={'document_id': self.identifier, 'version': 1,
            'mode': 'precise', 'bindings': {'SLOT_01': [], 'SLOT_02': []}, 'auto_apply': True}).json()
        group = job['groups'][0]
        self.assertEqual(group['composite_policy'], 'coherent-auto-v1')
        self.assertEqual(group['context'], [0, 0, 96, 72])
        self.assertEqual(len(group['images']), 3)
        calls = []
        def generate(prompt, images, aspect, output, settings=None):
            from PIL import ImageDraw
            calls.append(prompt)
            self.assertIn('LOCATOR', prompt)
            self.assertIn('A side view MUST remain a side view', prompt)
            self.assertIn('center_in_original_percent', prompt)
            self.assertIn('不要生成齐腰短夹克', prompt)
            self.assertTrue(images[2].name == 'annotated.png')
            candidate = Image.open(images[0]).convert('RGB')
            ox, oy = group['transform']['offset']
            ImageDraw.Draw(candidate).rectangle((18+ox, 8+oy, 37+ox, 61+oy), fill='#112233')
            output.mkdir(parents=True);candidate.save(output/'result.png')
            return output/'result.png'
        ai_provider.configure_runtime(generate=generate)
        self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
        result = self.poll_batch(job['job_id'])
        self.assertEqual(result['status'], 'succeeded', result)
        self.assertEqual(len(calls), 1)
        state = self.request('', method='GET')
        exported = self.exported(state['revision'])
        self.assertEqual(exported.getpixel((30, 38)), (17, 34, 51), '相邻定位框之间不能被裁回原图')
        self.assertEqual(exported.getpixel((25, 36)), self.original.getpixel((25, 36)), '保护区不得扩张覆盖')
        self.assertEqual(exported.getpixel((70, 38)), self.original.getpixel((70, 38)))
        self.assertEqual(state['qa']['changed_outside'], 0)
        final = Image.open(jobs.folder('jobs', job['job_id'])/'final.png')
        np.testing.assert_array_equal(np.asarray(exported), np.asarray(final))
        for sid, cid in state['active'].items():
            patch_info = layers.preview_patch(self.identifier, sid, cid, state['layers'][sid])
            self.assertEqual(patch_info['context'], [0, 0, 96, 72], '预览不能再次裁回锚点')
            alpha = Image.open(local.asset(self.identifier, 'candidates', cid)/'alpha.png').convert('L')
            disabled = layers.effective_mask(self.identifier, sid, {**state['layers'][sid], 'mask_enabled': False}, alpha, coherent=True)
            self.assertEqual(disabled.getpixel((30, 38)), 0, '显式禁用自动蒙版仍遵守原图层范围约定')
        state = self.request('/history/undo', {'expected_revision': state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])), np.asarray(self.original))
        state = self.request('/history/redo', {'expected_revision': state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])), np.asarray(final))

    def test_auto_reconstruction_does_not_merge_distant_columns(self):
        from canvas_core.atlas.submission import reconstruction_envelopes
        document = EditDocument(document_id=self.identifier, width=800, height=1000, slots=[
            EditSlot(slot_id='SLOT_01', name='上衣', bbox=(100, 100, 100, 200)),
            EditSlot(slot_id='SLOT_02', name='手袋', bbox=(110, 350, 80, 100)),
            EditSlot(slot_id='SLOT_03', name='另一人物', bbox=(600, 300, 100, 300))])
        envelopes = reconstruction_envelopes(document, document.slots)
        self.assertEqual(envelopes['SLOT_01'], envelopes['SLOT_02'])
        self.assertNotEqual(envelopes['SLOT_01'], envelopes['SLOT_03'])
        x, y, w, h = envelopes['SLOT_01']
        self.assertTrue(y < 100 and y+h > 450 and x+w < 600)

    def test_explicit_layer_mask_keeps_strict_scope_even_with_auto_drafts(self):
        for sid in ('SLOT_01', 'SLOT_02'):
            self.draft(sid, target='auto')
        state = local.read_state(self.identifier)
        state['layers'] = {'SLOT_01': {'mask_kind': 'rectangle', 'bbox': list(self.document.slots[0].bbox)}}
        local.store(self.identifier, state)
        response = self.client.post('/api/atlas/jobs/prepare', json={'document_id': self.identifier, 'version': 1,
            'mode': 'precise', 'bindings': {'SLOT_01': [], 'SLOT_02': []}})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertNotIn('composite_policy', response.json()['groups'][0])
        self.assertEqual(len(response.json()['groups'][0]['images']), 2)

    def test_coherent_vertical_subjects_have_valid_contexts_containing_their_anchors(self):
        self.document.slots[0].bbox = (20, 2, 12, 8)
        self.document.slots[1].bbox = (20, 60, 12, 8)
        write_json(jobs.folder('documents', self.identifier)/'document.json', self.document.model_dump(mode='json'))
        for sid in ('SLOT_01', 'SLOT_02'):
            self.draft(sid, target='auto')
        response = self.client.post('/api/atlas/jobs/prepare', json={'document_id': self.identifier, 'version': 1,
            'mode': 'precise', 'bindings': {'SLOT_01': [], 'SLOT_02': []}})
        self.assertEqual(response.status_code, 200, response.text)
        groups = response.json()['groups']
        self.assertEqual(len(groups), 2)
        self.assertEqual(groups[0]['context'][0], 0)
        self.assertEqual(groups[1]['context'][0], 0)
        self.assertEqual(groups[0]['context'][1]+groups[0]['context'][3], groups[1]['context'][1])
        for group, slot in zip(groups, self.document.slots):
            x, y, w, h = group['context'];sx, sy, sw, sh = slot.bbox
            self.assertTrue(w > 0 and h > 0 and x <= sx and y <= sy and x+w >= sx+sw and y+h >= sy+sh)

    def test_preserving_an_existing_coat_does_not_request_a_new_long_coat(self):
        self.draft('SLOT_01', target='auto', prompt='裤子改白，保持大衣不变')
        self.draft('SLOT_02', target='auto', prompt='鞋子改红，保留大衣原样')
        response = self.client.post('/api/atlas/jobs/prepare', json={'document_id': self.identifier, 'version': 1,
            'mode': 'precise', 'bindings': {'SLOT_01': [], 'SLOT_02': []}})
        self.assertEqual(response.status_code, 200, response.text)
        for group in response.json()['groups']:
            prompt = (jobs.folder('jobs', response.json()['job_id'])/group['group_id']/'prompt.txt').read_text(encoding='utf-8')
            self.assertNotIn('不要生成齐腰短夹克', prompt)

    def test_automatic_region_fallback_softens_only_outer_edge_and_unions_overlap(self):
        self.document.slots[1].bbox = (22,18,28,36)
        write_json(jobs.folder('documents',self.identifier)/'document.json',self.document.model_dump(mode='json'))
        draft = self.draft('SLOT_01', target='auto', prompt='鞋子改为白色皮鞋')
        mask = self.poll('masks', self.request('/masks', {'slot_id':'SLOT_01','draft_revision':draft['revision']})['id'])
        self.assertEqual(mask['target'], 'region')
        response = self.client.post('/api/atlas/jobs/prepare',json={'document_id':self.identifier,'version':1,'mode':'precise',
            'bindings':{'SLOT_01':[],'SLOT_02':[]},'mask_ids':{'SLOT_01':mask['id']},'auto_apply':True})
        self.assertEqual(response.status_code,200,response.text);job=response.json()
        out=jobs.folder('jobs',job['job_id'])/'group-01'
        raw=Image.open(out/'allowed.png').convert('L');alpha=Image.open(out/'display-alpha.png').convert('L')
        self.assertEqual(raw.getpixel((8,12)),255)
        self.assertTrue(0<alpha.getpixel((8,12))<255)
        self.assertEqual(alpha.getpixel((22,18)),255,'相交框取并集，不能将另一区域淡回原图')
        self.assertFalse(np.any((np.asarray(alpha)>0)&(np.asarray(raw)==0)))
        self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
        result=self.poll_batch(job['job_id']);self.assertEqual(result['status'],'succeeded',result)
        state=self.request('',method='GET');self.assertEqual(state['qa']['changed_outside'],0)
        candidate=np.asarray(Image.open(out/'candidate.png').convert('RGB'))
        x,y,w,h=job['groups'][0]['context'];layer=self.original.copy();layer.paste(Image.fromarray(candidate),(x,y))
        expected=Image.composite(layer,self.original,alpha)
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),np.asarray(expected))

    def test_ten_slot_boundaries_and_reference_budget(self):
        from canvas_core.atlas.submission import groups
        for count, expected in [(0, []), (1, [1]), (10, [10]), (11, [10, 1]), (20, [10, 10]), (21, [10, 10, 1])]:
            slots = [EditSlot(slot_id=f'SLOT_{i+1:02d}', name='区域', bbox=(0, 0, 8, 8)) for i in range(count)]
            for mode in ('quick', 'precise'):
                self.assertEqual([len(g) for g in groups(slots, mode, {s.slot_id: 1 for s in slots})], expected)
        with self.assertRaises(ValueError):
            groups(slots, 'precise', {slots[0].slot_id: 11})

    def test_overlap_uses_one_request_union_guide_and_single_alpha_blend(self):
        self.document.slots[1].bbox = (22, 18, 28, 36)
        self.document.slots[0].protected_boxes = [(24, 20, 2, 2)]
        write_json(jobs.folder('documents', self.identifier)/'document.json', self.document.model_dump(mode='json'))
        self.draft('SLOT_01', prompt='上衣改白色')
        self.draft('SLOT_02', prompt='裤子改红色')
        from canvas_core.atlas.submission import region_mask
        masks = {s.slot_id: region_mask(self.document, [s]).point(lambda v: 128 if v else 0) for s in self.document.slots}
        # 模拟用户已精修的两个独立灰度蒙版，孔洞不得被邻框的矩形误填。
        masks['SLOT_01'].putpixel((10, 16), 0)
        with patch.object(layers, 'effective_mask', side_effect=lambda identifier, sid, config, alpha: masks[sid]):
            response = self.client.post('/api/atlas/jobs/prepare', json={'document_id': self.identifier, 'version': 1,
                'mode': 'precise', 'bindings': {'SLOT_01': [], 'SLOT_02': []}, 'auto_apply': True})
        self.assertEqual(response.status_code, 200, response.text)
        job = response.json(); self.assertEqual(job['expected_calls'], 1)
        calls = []
        def generate(prompt, images, aspect, output, settings=None):
            calls.append((prompt, images))
            group = job['groups'][0]; x, y, w, h = group['context']
            union = np.maximum(np.asarray(masks['SLOT_01']), np.asarray(masks['SLOT_02']))
            guide = Image.open(images[1]).convert('L'); ox, oy = group['transform']['offset']
            np.testing.assert_array_equal(np.asarray(guide.crop((ox, oy, ox+w, oy+h))), union[y:y+h, x:x+w])
            self.assertIn('上衣改白色', prompt); self.assertIn('裤子改红色', prompt)
            self.assertNotIn('替换整个旧主体', prompt)
            output.mkdir(parents=True); Image.new('RGB', guide.size, '#527c6d').save(output/'result.png')
            return output/'result.png'
        ai_provider.configure_runtime(generate=generate)
        self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
        result = self.poll_batch(job['job_id']); self.assertEqual(result['status'], 'succeeded', result)
        self.assertEqual(len(calls), 1)
        state = self.request('', method='GET'); self.assertEqual(len(state['active']), 2)
        union = Image.fromarray(np.maximum(np.asarray(masks['SLOT_01']), np.asarray(masks['SLOT_02'])))
        expected = Image.composite(Image.new('RGB', self.original.size, '#527c6d'), self.original, union)
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])), np.asarray(expected))
        state = self.request('/history/undo', {'expected_revision': state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])), np.asarray(self.original))
        state = self.request('/history/redo', {'expected_revision': state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])), np.asarray(expected))

    def test_batch_rejects_stale_explicit_masks_without_generation(self):
        draft = self.draft()
        mask = self.poll('masks', self.request('/masks', {'slot_id': 'SLOT_01', 'draft_revision': draft['revision']})['id'])
        self.draft(revision=draft['revision'], prompt='新的修改要求')
        response = self.client.post('/api/atlas/jobs/prepare', json={'document_id': self.identifier, 'version': 1,
            'mode': 'precise', 'bindings': {'SLOT_01': []}, 'mask_ids': {'SLOT_01': mask['id']}})
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self.calls, [])

    def setUp(self):
        super().setUp()
        self.client.app.include_router(layers.router, prefix='/api/atlas')
        ai_provider.configure_runtime(capabilities=lambda: {'configured': True, 'generator_available': True, 'generation_model': 'test-model'})

    def tearDown(self):
        deadline=time.monotonic()+5
        while jobs.ACTIVE and time.monotonic()<deadline:
            time.sleep(.02)
        super().tearDown()

    def upload(self, sid, color, auto_apply=False):
        slot=next(s for s in self.document.slots if s.slot_id==sid)
        data=io.BytesIO();Image.new('RGBA',slot.bbox[2:],color).save(data,format='PNG')
        response=self.client.post(self.base+'/layers/'+sid+'/import',files={'image':('result.png',data.getvalue(),'image/png')},data={'expected_revision':self.request('',method='GET')['revision'],'auto_apply':str(auto_apply).lower()})
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def delete_layer(self,sid,revision):
        document=self.client.get('/api/atlas/documents/'+self.identifier).json()
        return self.request('/layers/'+sid+'/delete',{'expected_revision':revision,'expected_document_version':document['version']})

    def test_delete_empty_annotation_and_undo_redo_preserves_other_slots(self):
        state=self.delete_layer('SLOT_02',0)
        self.assertEqual([s['slot_id'] for s in state['document']['slots']],['SLOT_01'])
        self.assertTrue(state['can_undo']);self.assertIn('SLOT_02',state['removed_slots'])
        document=state['document'];document['slots'].append(EditSlot(slot_id='SLOT_03',name='新增第三框',bbox=(60,1,10,8)).model_dump(mode='json'))
        self.client.put('/api/atlas/documents/'+self.identifier,json=document).raise_for_status()
        state=self.request('/history/undo',{'expected_revision':state['revision']})
        self.assertEqual([s['slot_id'] for s in state['document']['slots']],['SLOT_01','SLOT_02','SLOT_03'])
        state=self.request('/history/redo',{'expected_revision':state['revision']})
        self.assertEqual([s['slot_id'] for s in state['document']['slots']],['SLOT_01','SLOT_03'])
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),np.asarray(self.original))

    def test_single_apply_overlap_stack_eye_mask_and_delete_restore_pixels(self):
        self.document.slots[1].bbox=(22,18,28,36)
        write_json(jobs.folder('documents',self.identifier)/'document.json',self.document.model_dump(mode='json'))
        lower=self.upload('SLOT_02','blue');upper=self.upload('SLOT_01','red')
        state=self.apply(lower,0);state=self.apply(upper,state['revision'])
        self.assertGreater(state['layers']['SLOT_01']['order'],state['layers']['SLOT_02']['order'])
        self.assertEqual(self.exported(state['revision']).getpixel((24,20)),(255,0,0))
        state=self.request('/layers',{'expected_revision':state['revision'],'layers':[{'slot_id':'SLOT_02'},{'slot_id':'SLOT_01','visible':False}]},'PUT')
        self.assertEqual(self.exported(state['revision']).getpixel((24,20)),(0,0,255))
        state=self.request('/layers',{'expected_revision':state['revision'],'layers':[{'slot_id':'SLOT_02'},{'slot_id':'SLOT_01','opacity':50}]},'PUT')
        self.assertEqual(self.exported(state['revision']).getpixel((24,20)),(128,0,127))
        before=np.asarray(self.exported(state['revision']))
        state=self.delete_layer('SLOT_01',state['revision'])
        self.assertNotIn('SLOT_01',state['active']);self.assertEqual(self.exported(state['revision']).getpixel((24,20)),(0,0,255))
        state=self.request('/history/undo',{'expected_revision':state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),before)
        self.assertEqual(state['layers']['SLOT_01']['opacity'],50)
        state=self.request('/history/redo',{'expected_revision':state['revision']})
        self.assertEqual(self.exported(state['revision']).getpixel((24,20)),(0,0,255))

    def test_delete_rolls_back_document_and_state_when_composition_fails(self):
        candidate=self.upload('SLOT_01','red');state=self.apply(candidate,0)
        before=jobs.get_document(self.identifier).model_dump(mode='json');saved=copy.deepcopy(layers.local.read_state(self.identifier))
        with patch.object(layers.local,'compose',side_effect=RuntimeError('isolated disk failure')):
            with self.assertRaisesRegex(RuntimeError,'isolated disk failure'):self.delete_layer('SLOT_01',state['revision'])
        self.assertEqual(jobs.get_document(self.identifier).model_dump(mode='json'),before)
        self.assertEqual(layers.local.read_state(self.identifier),saved)
        self.assertFalse((layers.local.root(self.identifier)/'document-change.json').exists())

    def test_interrupted_document_transaction_recovers_before_any_document_read(self):
        before=jobs.get_document(self.identifier);state=layers.local.read_state(self.identifier)
        folder=layers.local.root(self.identifier);folder.mkdir(parents=True,exist_ok=True)
        journal=folder/'document-change.json'
        write_json(journal,{'id':'pending-test','document':before.model_dump(mode='json'),'state':state})
        changed=before.model_copy(deep=True);changed.slots.pop();write_json(jobs.folder('documents',self.identifier)/'document.json',changed.model_dump(mode='json'))
        self.assertEqual(jobs.get_document(self.identifier),before)
        self.assertFalse(journal.exists())
        deleted=self.delete_layer('SLOT_02',0);committed=layers.local.read_state(self.identifier)
        write_json(journal,{'id':committed['document_transaction'],'document':before.model_dump(mode='json'),'state':state})
        self.assertEqual([s.slot_id for s in jobs.get_document(self.identifier).slots],['SLOT_01'])
        self.assertFalse(journal.exists());self.assertEqual(layers.local.read_state(self.identifier)['revision'],deleted['revision'])

    def test_deleted_slot_number_cannot_be_reused_and_stale_delete_is_rejected(self):
        self.request('/layers/SLOT_02/delete',{'expected_revision':0,'expected_document_version':999},status=409)
        state=self.delete_layer('SLOT_02',0);document=state['document']
        document['slots'].append(self.document.slots[1].model_dump(mode='json'))
        self.assertEqual(self.client.put('/api/atlas/documents/'+self.identifier,json=document).status_code,409)
        self.assertEqual(self.request('',method='GET')['revision'],state['revision'])

    def poll_batch(self, jid):
        for _ in range(300):
            response=self.client.get('/api/atlas/jobs/'+jid);self.assertEqual(response.status_code,200,response.text)
            value=response.json()
            if value['status'] not in ('prepared','running'):
                return value
            time.sleep(.01)
        self.fail('分组未完成')

    def prepare_batch(self, count=24, multi=False, mode='quick', auto_apply=False):
        self.document.slots=[EditSlot(slot_id=f'SLOT_{i+1:02d}',name=f'Area {i+1}',bbox=(2+i%4*23,2+i//4*11,18,8),z_index=i) for i in range(count)]
        write_json(jobs.folder('documents',self.identifier)/'document.json',self.document.model_dump(mode='json'))
        ref='112233aabbcc';path=jobs.folder('references',ref);path.mkdir(parents=True,exist_ok=True);self.original.save(path/'reference.png')
        bindings={s.slot_id:([ref]*10 if multi and i==0 else ref) for i,s in enumerate(self.document.slots)}
        response=self.client.post('/api/atlas/jobs/prepare',json={'document_id':self.identifier,'version':1,'mode':mode,'bindings':bindings,'auto_apply':auto_apply})
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def test_grouped_results_display_automatically_and_remain_undoable(self):
        job=self.prepare_batch(count=7,auto_apply=True)
        self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
        result=self.poll_batch(job['job_id']);self.assertEqual(result['status'],'succeeded',result)
        state=self.request('',method='GET');self.assertEqual(len(state['active']),7)
        self.assertTrue(all(c['activation_state']=='displayed' for c in state['candidates']))
        state=self.request('/history/undo',{'expected_revision':state['revision']})
        self.assertEqual(state['active'], {})
        state=self.request('/history/redo',{'expected_revision':state['revision']})
        self.assertEqual(len(state['active']),7);self.assertEqual(state['qa']['changed_outside'],0)

    def test_imported_result_can_display_without_a_second_apply_request(self):
        result=self.upload('SLOT_01','red',auto_apply=True)
        state=self.request('',method='GET')
        self.assertEqual(state['active']['SLOT_01'],result['id'])
        self.assertEqual(self.exported(state['revision']).getpixel((12,15)),(255,0,0))
        state=self.request('/history/undo',{'expected_revision':state['revision']})
        self.assertEqual(state['active'],{})

    def test_disabled_mask_preserves_pixels_asset_history_and_preview_cache(self):
        self.upload('SLOT_01','red',auto_apply=True)
        state=self.request('',method='GET')
        slot=self.document.slots[0]
        raw=io.BytesIO();Image.new('L',slot.bbox[2:],0).save(raw,format='PNG')
        response=self.client.post(self.base+'/layers/SLOT_01/mask',
            files={'image':('black.png',raw.getvalue(),'image/png')},data={'expected_revision':state['revision']})
        self.assertEqual(response.status_code,200,response.text)
        painted=response.json();mid=painted['layers']['SLOT_01']['mask_id']
        np.testing.assert_array_equal(np.asarray(self.exported(painted['revision'])),np.asarray(self.original))
        state=self.request('/layers',{'expected_revision':painted['revision'],
            'layers':[{'slot_id':'SLOT_01','mask_kind':'painted','mask_id':mid,'mask_enabled':False}]},'PUT')
        self.assertEqual(state['layers']['SLOT_01']['mask_id'],mid)
        self.assertEqual(self.exported(state['revision']).getpixel((12,15)),(255,0,0))
        self.assertNotEqual(state['layer_previews']['SLOT_01']['url'],painted['layer_previews']['SLOT_01']['url'])
        restored=self.request('/history/undo',{'expected_revision':state['revision']})
        np.testing.assert_array_equal(np.asarray(self.exported(restored['revision'])),np.asarray(self.original))
        redone=self.request('/history/redo',{'expected_revision':restored['revision']})
        self.assertFalse(redone['layers']['SLOT_01']['mask_enabled'])
        self.assertEqual(redone['layers']['SLOT_01']['mask_id'],mid)
        # 禁用蒙版仍服从保护区和标定边界，透明度继续生效。
        self.assertEqual(self.exported(redone['revision']).getpixel((0,0)),self.original.getpixel((0,0)))

    def test_generated_result_preserves_hidden_layer_opacity_and_shape(self):
        self.request('/layers',{'expected_revision':0,'layers':[{'slot_id':'SLOT_01','visible':False,'opacity':41,'mask_kind':'ellipse'}]},'PUT')
        candidate=self.candidate(auto_apply=True)
        state=self.request('',method='GET')
        self.assertEqual(state['active']['SLOT_01'],candidate['id'])
        self.assertEqual(state['layers']['SLOT_01']['opacity'],41)
        self.assertEqual(state['layers']['SLOT_01']['mask_kind'],'ellipse')
        self.assertFalse(state['layers']['SLOT_01']['visible'])
        np.testing.assert_array_equal(np.asarray(self.exported(state['revision'])),np.asarray(self.original))

    def test_cancelled_group_never_automatically_displays_late_results(self):
        entered=threading.Event();release=threading.Event();generate=ai_provider._runtime['generate']
        def delayed(*args,**kwargs):entered.set();release.wait(5);return generate(*args,**kwargs)
        ai_provider.configure_runtime(generate=delayed)
        job=self.prepare_batch(count=7,auto_apply=True)
        self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
        try:
            self.assertTrue(entered.wait(5))
            self.client.post('/api/atlas/jobs/'+job['job_id']+'/cancel').raise_for_status()
        finally:release.set()
        deadline=time.monotonic()+5
        while 'job:'+job['job_id'] in jobs.ACTIVE and time.monotonic()<deadline:time.sleep(.01)
        self.assertNotIn('job:'+job['job_id'],jobs.ACTIVE)
        self.assertEqual(self.request('',method='GET')['active'],{})
        self.assertEqual(self.request('',method='GET')['candidates'],[])

    def test_precise_groups_display_generated_images_despite_alignment_differences(self):
        job=self.prepare_batch(count=2,mode='precise')
        with (patch.object(jobs,'group_alignment',return_value={'passed':False,'max_drift_px':30}),
              patch.object(jobs,'marker_residue',return_value=True)):
            self.client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
            result=self.poll_batch(job['job_id'])
        self.assertEqual(result['status'],'succeeded',result)
        self.assertTrue(all(g['alignment_warning'] and g['content_warning'] for g in result['groups']))
        state=self.request('',method='GET')
        self.assertEqual(len(state['candidates']),2)
        self.assertTrue(all(c['status']=='succeeded' and c['alignment_warning'] for c in state['candidates']))
        self.assertEqual(state['active'],{})
        state=self.apply(state['candidates'][0],0)
        self.assertEqual(state['qa']['changed_outside'],0)

    def test_real_ten_reference_concurrency_retry_and_per_slot_candidates(self):
        self.draft(prompt='移除手上的裙子和腰带')
        job=self.prepare_batch();self.assertEqual([len(g['slot_ids']) for g in job['groups']],[10,10,4])
        self.assertEqual([len(g['reference_images']) for g in job['groups']],[10,10,4])
        self.assertEqual([len(g['images']) for g in job['groups']],[12,12,6])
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
        state=self.request('',method='GET');self.assertEqual(len(state['candidates']),14);self.assertEqual(state['active'],{})
        fail_second=False
        response=self.client.post('/api/atlas/jobs/'+job['job_id']+'/retry',json={'group_ids':['group-02']});self.assertEqual(response.status_code,200,response.text)
        result=self.poll_batch(job['job_id']);self.assertEqual(result['status'],'succeeded',result)
        self.assertEqual([g['attempt'] for g in result['groups']],[1,2,1])
        state=self.request('',method='GET');self.assertEqual(len(state['candidates']),24)
        first=next(c for c in state['candidates'] if c['slot_id']=='SLOT_01')
        self.assertEqual(first['draft']['prompt'],'移除手上的裙子和腰带')
        self.assertTrue(all(c['draft']['prompt']=='' for c in state['candidates'] if c['slot_id']!='SLOT_01'))
        applied=self.request('/layers/apply',{'expected_revision':state['revision'],'candidate_ids':[c['id'] for c in state['candidates']]})
        self.assertEqual(len(applied['active']),24);self.assertEqual(applied['qa']['changed_outside'],0)
        self.assertEqual(Image.open(io.BytesIO(self.client.get(applied['export_url']).content)).size,(96,72))

    def test_multireference_early_split_and_cancel_discards_late_results(self):
        job=self.prepare_batch(13,multi=True);self.assertEqual([len(g['slot_ids']) for g in job['groups']],[1,10,2])
        self.assertTrue(all(ref['slot_id']=='SLOT_01' for ref in job['groups'][0]['reference_images']))
        copied=self.client.post('/api/atlas/jobs/'+job['job_id']+'/copy-document');self.assertEqual(copied.status_code,200,copied.text)
        state=self.client.get('/api/atlas/documents/'+copied.json()['document_id']+'/local').json()
        self.assertEqual(len(state['drafts']['SLOT_01']['references']),10)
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
