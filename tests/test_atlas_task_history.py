"""真实历史接口与磁盘回收：隔离账号目录，不访问用户历史。"""
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from canvas_core.atlas import edit_jobs as jobs, local_edits as local, task_history as history
from canvas_core.atlas.submission import write_json as save_json


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    save_json(path, value)


class AtlasTaskHistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.previous = dict(jobs._runtime)
        jobs.configure_runtime(data_root=lambda: self.root, artifact_url=lambda p: '/artifacts/' + p.relative_to(self.root).as_posix())
        app = FastAPI()
        for router in (jobs.router, local.router, history.router):
            app.include_router(router, prefix='/api/atlas')
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        history.LEASES.pop(str(self.root), None)
        history.LAST_CLEANUP.pop(str(self.root), None)
        jobs._runtime.clear(); jobs._runtime.update(self.previous)
        self.temp.cleanup()

    def document(self, age=0, name='历史设计'):
        image = io.BytesIO(); Image.new('RGB', (40, 60), '#6895bb').save(image, 'PNG')
        response = self.client.post('/api/atlas/documents', files={'image': (name+'.png', image.getvalue(), 'image/png')})
        self.assertEqual(response.status_code, 200, response.text)
        doc = response.json()
        write_json(jobs.folder('documents', doc['document_id'])/'history.json', {'updated_at': time.time()-age*86400})
        return doc

    def task_ids(self):
        history.LAST_CLEANUP.clear()
        return [task['document_id'] for task in self.client.get('/api/atlas/history/tasks').json()['tasks']]

    def test_default_expiry_and_recent_task_preserves_edit_state(self):
        old = self.document(8); recent = self.document(6)
        folder = jobs.folder('documents', recent['document_id'])
        write_json(folder/'local/state.json', {'drafts': {'SLOT_01': {'prompt': '保留草稿'}}})
        self.assertEqual(self.task_ids(), [recent['document_id']])
        self.assertFalse(jobs.folder('documents', old['document_id']).exists())
        self.assertEqual(json.loads((folder/'local/state.json').read_text(encoding='utf-8'))['drafts']['SLOT_01']['prompt'], '保留草稿')
        self.assertEqual(self.client.get('/api/atlas/history/settings').json(), {'retention': '7d'})
        self.assertEqual(self.client.get('/api/atlas/documents/'+recent['document_id']).status_code, 200)
        self.assertGreater(json.loads((folder/'history.json').read_text(encoding='utf-8'))['updated_at'], time.time()-5)

    def test_none_month_forever_and_validation(self):
        for value, age, retained in [('30d', 29, True), ('30d', 31, False), ('forever', 999, True), ('none', 0, False)]:
            self.client.put('/api/atlas/history/settings', json={'retention': 'forever'})
            doc = self.document(age)
            response = self.client.put('/api/atlas/history/settings', json={'retention': value})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(jobs.folder('documents', doc['document_id']).exists(), retained)
        self.assertEqual(self.client.put('/api/atlas/history/settings', json={'retention': 'bad'}).status_code, 422)
        self.assertEqual(self.client.post('/api/atlas/history/lease', json={'client_id': '../invalid', 'document_ids': []}).status_code, 422)

    def test_leases_running_job_local_and_analysis_are_protected(self):
        docs = [self.document(10) for _ in range(4)]
        client='history-test-client'
        jid='123456abcdef'; out=jobs.folder('jobs', jid);out.mkdir(parents=True)
        write_json(out/'job.json', {'job_id': jid, 'document_id': docs[1]['document_id'], 'status': 'running'})
        key='local:'+str(jobs.folder('documents', docs[2]['document_id'])/'local/masks/111111111111')
        aid='abcdef123456';out=jobs.folder('analyses',aid);out.mkdir(parents=True)
        write_json(out/'request.json', {'document_id': docs[3]['document_id']})
        jobs.ACTIVE.update({'job:'+jid,key,'analysis:'+aid})
        try:
            self.client.post('/api/atlas/history/lease', json={'client_id': client, 'document_ids': [docs[0]['document_id']]})
            self.assertEqual(set(self.task_ids()), {doc['document_id'] for doc in docs})
            self.client.post('/api/atlas/history/cleanup')
            self.assertTrue(all(jobs.folder('documents', doc['document_id']).is_dir() for doc in docs))
        finally:
            jobs.ACTIVE.difference_update({'job:'+jid,key,'analysis:'+aid})
        self.client.post('/api/atlas/history/lease', json={'client_id': client, 'document_ids': []})
        self.assertEqual(self.task_ids(), [])

    def test_cleanup_preserves_generated_works_and_only_unreferenced_old_references(self):
        doc=self.document(); keep=self.document()
        self.client.post('/api/atlas/history/lease', json={'client_id': 'history-active', 'document_ids': [keep['document_id']]})
        identifier='012345abcdef';out=jobs.folder('jobs',identifier);out.mkdir(parents=True)
        for name in ('original.png','final.png'):
            Image.new('RGB',(40,60),'#aa3366').save(out/name)
        original=(out/'final.png').read_bytes()
        write_json(out/'submission.json', {'document': doc})
        write_json(out/'job.json', {'job_id': identifier, 'document_id': doc['document_id'], 'status': 'succeeded', 'groups': [], 'favorite': True})
        (out/'temporary.bin').write_bytes(b'x'*4096)
        for rid in ('111111111111','222222222222','333333333333'):
            folder=jobs.folder('references',rid);folder.mkdir(parents=True);(folder/'reference.png').write_bytes(b'reference')
            if rid!='333333333333':os.utime(folder/'reference.png',(time.time()-2*86400,)*2)
        write_json(jobs.folder('documents',keep['document_id'])/'bindings.json', {'references': ['111111111111']})
        response=self.client.post('/api/atlas/history/cleanup').json()
        self.assertEqual(response['cleanup']['deleted_tasks'],1)
        self.assertGreaterEqual(response['cleanup']['freed_bytes'],4096)
        self.assertEqual((out/'final.png').read_bytes(),original)
        self.assertTrue(jobs.read(out/'job.json')['favorite'])
        self.assertTrue(jobs.read(out/'job.json')['history_archived'])
        self.assertFalse((out/'temporary.bin').exists())
        self.assertTrue(jobs.folder('references','111111111111').exists())
        self.assertFalse(jobs.folder('references','222222222222').exists())
        self.assertTrue(jobs.folder('references','333333333333').exists())
        self.assertEqual(self.client.get('/api/atlas/jobs').json(),[])
        gallery = self.client.get('/api/atlas/jobs?include_trashed=true&include_archived=true').json()
        self.assertEqual([item['job_id'] for item in gallery], [identifier])
        self.assertEqual(self.client.get('/api/atlas/jobs/'+identifier+'/download/result').content, original)
        self.assertEqual(self.client.get('/api/atlas/jobs/'+identifier).json()['output_url'], '/artifacts/jobs/'+identifier+'/final.png')

    def test_version_clear_undo_and_delete_are_project_scoped(self):
        a=self.document();b=self.document();vids=[]
        for doc in (a,b):
            cid='123456789abc';path=jobs.folder('documents',doc['document_id'])/'local/candidates'/cid
            write_json(path/'status.json', {'id':cid})
            vids.append('local-'+doc['document_id']+'-'+cid)
        clear=self.client.post('/api/atlas/versions',json={'action':'clear','document_id':a['document_id']}).json()
        self.assertEqual(clear['hidden'],vids[:1])
        self.assertEqual(self.client.get('/api/atlas/versions',params={'document_id':b['document_id']}).json()['hidden'],[])
        self.client.post('/api/atlas/versions',json={'action':'delete','document_id':b['document_id'],'version_ids':vids})
        self.client.post('/api/atlas/versions',json={'action':'undo','document_id':a['document_id']})
        self.assertEqual(self.client.get('/api/atlas/versions',params={'document_id':a['document_id']}).json()['hidden'],[])
        self.assertEqual(self.client.get('/api/atlas/versions',params={'document_id':b['document_id']}).json()['hidden'],vids[1:])

    def test_account_roots_and_legacy_version_migration(self):
        doc=self.document();cid='112233445566'
        write_json(jobs.folder('documents',doc['document_id'])/'local/candidates'/cid/'status.json', {'id':cid})
        own='local-'+doc['document_id']+'-'+cid
        write_json(self.root/'version-library.json', {'hidden':[own,'unrelated'], 'undo':[[own,'unrelated']]})
        migrated=self.client.get('/api/atlas/versions',params={'document_id':doc['document_id']}).json()
        self.assertEqual(migrated['hidden'],[own]);self.assertEqual(migrated['undo_count'],1)
        self.client.put('/api/atlas/history/settings',json={'retention':'forever'})
        with tempfile.TemporaryDirectory() as other:
            jobs.configure_runtime(data_root=lambda:Path(other))
            self.assertEqual(self.client.get('/api/atlas/history/settings').json(),{'retention':'7d'})
            self.assertEqual(self.task_ids(),[])
        jobs.configure_runtime(data_root=lambda:self.root)
        self.assertIn(doc['document_id'],self.task_ids())
