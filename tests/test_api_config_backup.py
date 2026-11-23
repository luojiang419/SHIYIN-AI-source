import asyncio
import copy
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from canvas_core.api_config_backup import seal_api_backup, open_api_backup, merge_api_import


class PortableBackupTests(unittest.TestCase):
    def test_cross_machine_roundtrip_all_fields(self):
        providers = [{"id":"custom-old", "name":"旧配置", "image_models":["image-a"], "chat_models":["chat-a"],
                      "video_models":["video-a"], "ms_loras":[{"id":"lora"}], "future_field":{"keep":True}}]
        secrets = {"API_PROVIDER_CUSTOM_OLD_KEY":"test-secret"}
        extras = {"runninghub_workflows":{"workflow-id":{"fields":[{"node":"4"}]}}}
        raw = seal_api_backup(providers, secrets, "test-password", extras)
        self.assertNotIn(b'test-secret',raw)
        self.assertEqual(open_api_backup(raw,"test-password"),{"providers":providers,"secrets":secrets,"extras":extras})
        with self.assertRaisesRegex(ValueError,"密码错误"):
            open_api_backup(raw,"wrong-password")
        damaged=json.loads(raw);damaged['data']=damaged['data'][:-8]+'AAAAAAAA'
        with self.assertRaises(ValueError):open_api_backup(json.dumps(damaged).encode(),"test-password")

    def test_invalid_file_and_duplicate_ids(self):
        for raw in (b'[]',b'null',b'not-json'):
            with self.assertRaises(ValueError):open_api_backup(raw,'password')
        raw=seal_api_backup([{'id':'same'},{'id':'same'}],{},'password')
        with self.assertRaisesRegex(ValueError,'重复'):open_api_backup(raw,'password')

    def test_merge_keeps_other_configuration_and_order(self):
        current=[{'id':'a','unknown':1},{'id':'b','unknown':2}]
        self.assertEqual(merge_api_import(current,[{'id':'b','new':3},{'id':'c'}]),[{'id':'b','new':3},{'id':'c'},{'id':'a','unknown':1}])


class ApiBackupIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main=main

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.providers=[{'id':'custom-old','name':'旧配置','base_url':'https://example.invalid','protocol':'openai','image_models':['old-image'],'video_models':['old-video'],'chat_models':['old-chat'],'unknown_field':{'retained':True}}, {'id':'another','name':'另外配置','protocol':'openai','enabled':False,'image_models':[],'chat_models':[],'video_models':[]}]
        self.secrets={'API_PROVIDER_CUSTOM_OLD_KEY':'saved-secret'}
        self.workflows={'w1':{'fields':[{'nodeId':'3','value':'old'}]}}
        self.removed_ids=['jimeng']
        self.default_ids={}
        def get_setting(key, _default):
            return {'value': dict(self.default_ids) if key == 'api_default_providers' else {'ids': list(self.removed_ids)}}
        def save_setting(key, value):
            if key == 'api_default_providers':self.default_ids=dict(value)
            else:self.removed_ids=list(value['ids'])
        database=SimpleNamespace(
            get_setting=get_setting,
            save_setting=save_setting,
        )
        def save(items):self.providers=copy.deepcopy(items)
        def secrets_update(values):self.secrets.update(values)
        patches={
            'require_local_admin':lambda _:None,'require_admin':lambda _:None,
            'api_backup_providers':lambda:copy.deepcopy(self.providers),
            'load_api_providers':lambda:copy.deepcopy(self.providers),
            'save_api_providers':save,'api_backup_secrets':lambda _:dict(self.secrets),
            'update_env_values':secrets_update,'read_api_env_value':lambda key:self.secrets.get(key,''),
            'reload_env_globals':lambda:None,'public_api_providers':lambda:copy.deepcopy(self.providers),
            'public_provider':lambda item:copy.deepcopy(item),
            'load_runninghub_workflow_store':lambda:copy.deepcopy(self.workflows),
            'save_runninghub_workflow_store':lambda values:setattr(self,'workflows',copy.deepcopy(values)),
            'linkfox_tool_gateway':lambda:'https://gateway.example.invalid',
            'ADMIN_DATABASE':database,
            'APP_PATHS':SimpleNamespace(data_root=Path(self.tmp.name)),
        }
        for key,value in patches.items():
            patcher=patch.object(self.main,key,value);patcher.start();self.addCleanup(patcher.stop)

    def test_single_card_save_preserves_unrelated_fields_and_secret(self):
        before=copy.deepcopy(self.providers[1])
        result=self.main.save_api_card('custom-old',self.main.ApiProviderPayload(id='custom-old',name='改名'),None)
        self.assertEqual(result['provider']['name'],'改名')
        self.assertEqual(self.providers[1],before)
        self.assertEqual(self.providers[0]['video_models'],['old-video'])
        self.assertTrue(self.providers[0]['unknown_field']['retained'])
        self.assertEqual(self.secrets['API_PROVIDER_CUSTOM_OLD_KEY'],'saved-secret')

    def test_builtin_and_virtual_cards_can_be_deleted_and_stay_removed(self):
        ids = ['grsai','modelscope','runninghub','volcengine','lingjing','codex','ecommerce-vision','local-vision']
        self.providers = [{'id': pid, 'name': pid, 'image_models':['image-a']} for pid in ids]
        self.default_ids = {'image':'grsai','video':'linkfox','chat':'codex'}
        for pid in [*ids, 'linkfox']:
            result = self.main.delete_api_card(pid, None)
            self.assertEqual(result['deleted'], pid)
            self.assertIn(pid, self.removed_ids)
            self.assertNotIn(pid, self.default_ids.values())
        self.assertEqual(self.providers, [])
        self.assertEqual(self.default_ids, {})
        # 默认预置合并也必须遵守删除记录，不能在刷新或重启后恢复卡片。
        self.assertFalse(any(p['id'] in ids for p in self.main.merge_default_api_providers([])))
        self.assertIn('linkfox', asyncio.run(self.main.api_providers())['removed_provider_ids'])
        with self.assertRaises(self.main.HTTPException):
            self.main.get_api_provider('linkfox', kind='video')

    def test_saving_deleted_builtin_card_explicitly_restores_it(self):
        self.providers.append({'id':'grsai','name':'Grsai API','protocol':'openai','image_models':['old-image']})
        self.main.delete_api_card('grsai', None)
        self.main.save_api_card('grsai', self.main.ApiProviderPayload(id='grsai', name='重新添加'), None)
        self.assertNotIn('grsai', self.removed_ids)
        self.assertTrue(any(p['id']=='grsai' for p in self.providers))

    def test_defaults_are_independent_persisted_and_do_not_reorder_cards(self):
        original=copy.deepcopy(self.providers)
        result=self.main.set_api_default_provider(self.main.ApiDefaultProviderRequest(provider_id='custom-old',categories=['image']),None)
        self.assertEqual(result['default_provider_ids'],{'image':'custom-old'})
        self.main.set_api_default_provider(self.main.ApiDefaultProviderRequest(provider_id='custom-old',categories=['video','chat']),None)
        self.assertEqual(self.default_ids,{'image':'custom-old','video':'custom-old','chat':'custom-old'})
        self.assertEqual(self.providers,original)
        self.main.reorder_api_cards(['another','custom-old'],None)
        self.assertEqual(self.main.api_default_provider_ids()['image'],'custom-old')

    def test_default_rejects_disabled_missing_models_or_invalid_categories(self):
        for provider_id,categories in [('another',['image']),('absent',['image']),('custom-old',['invalid']),('custom-old',[])]:
            with self.assertRaises(self.main.HTTPException):
                self.main.set_api_default_provider(self.main.ApiDefaultProviderRequest(provider_id=provider_id,categories=categories),None)
        self.assertEqual(self.default_ids,{})

    def test_default_backup_import_and_exact_rollback(self):
        self.default_ids={'image':'custom-old','chat':'custom-old'}
        response=asyncio.run(self.main.create_api_backup(self.main.ApiBackupRequest(password='test-password'),None))
        payload=open_api_backup(response.body,'test-password')
        self.assertEqual(payload['extras']['default_provider_ids'],self.default_ids)
        self.default_ids={'video':'linkfox'}
        result=self.main.apply_api_backup(payload,'test-password')
        self.assertEqual(self.default_ids,{'image':'custom-old','chat':'custom-old','video':'linkfox'})
        rollback=Path(self.tmp.name)/'api-config-backups'/result['rollback_backup']
        self.main.apply_api_backup(open_api_backup(rollback.read_bytes(),'test-password'),'test-password')
        self.assertEqual(self.default_ids,{'video':'linkfox'})

    def test_legacy_backup_keeps_existing_defaults(self):
        self.default_ids={'image':'custom-old'}
        self.main.apply_api_backup({'providers':copy.deepcopy(self.providers),'secrets':{},'extras':{}},'test-password')
        self.assertEqual(self.default_ids,{'image':'custom-old'})

    def test_backup_import_restores_secrets_workflows_and_keeps_others(self):
        response=asyncio.run(self.main.create_api_backup(self.main.ApiBackupRequest(password='test-password',save_local=True),None))
        payload=open_api_backup(response.body,'test-password')
        self.providers=[{'id':'new-local','name':'新增本地','image_models':[]}]
        self.secrets={};self.workflows={}
        self.main.validate_api_backup_content(payload)
        result=self.main.apply_api_backup(payload,'test-password')
        self.assertEqual(result['added'],2)
        self.assertEqual([p['id'] for p in self.providers],['custom-old','another','new-local'])
        self.assertEqual(self.secrets['API_PROVIDER_CUSTOM_OLD_KEY'],'saved-secret')
        self.assertEqual(self.workflows['w1']['fields'][0]['value'],'old')
        rollback=Path(self.tmp.name)/'api-config-backups'/result['rollback_backup']
        self.assertEqual(open_api_backup(rollback.read_bytes(),'test-password')['providers'][0]['id'],'new-local')

    def test_automatic_rollback_is_an_exact_snapshot(self):
        original=copy.deepcopy(self.providers)
        incoming={'providers':[{'id':'imported','name':'导入配置','image_models':[]}],
                  'secrets':{'API_PROVIDER_IMPORTED_KEY':'imported-secret'},
                  'extras':{'runninghub_workflows':{'new':{}},'removed_provider_ids':[]}}
        first=self.main.apply_api_backup(incoming,'test-password')
        rollback_path=Path(self.tmp.name)/'api-config-backups'/first['rollback_backup']
        rollback=open_api_backup(rollback_path.read_bytes(),'test-password')
        self.assertEqual(rollback['extras']['restore_mode'],'replace')
        self.providers.append({'id':'after-import','image_models':[]})
        self.secrets['API_PROVIDER_AFTER_IMPORT_KEY']='should-be-cleared'
        self.workflows={'new':{},'after':{}}
        result=self.main.apply_api_backup(rollback,'test-password')
        self.assertEqual(result['restore_mode'],'replace')
        self.assertEqual(self.providers,original)
        self.assertEqual(self.secrets['API_PROVIDER_AFTER_IMPORT_KEY'],'')
        self.assertEqual(self.workflows,{'w1':{'fields':[{'nodeId':'3','value':'old'}]}})
        self.assertEqual(self.removed_ids,['jimeng'])

    def test_import_failure_rolls_back_all_configuration(self):
        original=copy.deepcopy(self.providers)
        payload={'providers':[{'id':'imported','image_models':[]}],'secrets':{},'extras':{'runninghub_workflows':{'bad':{}}}}
        original_save=self.main.save_runninghub_workflow_store
        def fail_once(values):
            if 'bad' in values:raise RuntimeError('模拟写入失败')
            original_save(values)
        with patch.object(self.main,'save_runninghub_workflow_store',side_effect=fail_once):
            with self.assertRaises(RuntimeError):self.main.apply_api_backup(payload,'test-password')
        self.assertEqual(self.providers,original)
        self.assertIn('w1',self.workflows)

    def test_rejects_foreign_secret_names_before_import(self):
        from fastapi import HTTPException
        with self.assertRaises(HTTPException):
            self.main.validate_api_backup_content({'providers':[{'id':'custom'}],'secrets':{'UNRELATED_TOKEN':'x'}})


if __name__=='__main__':unittest.main()
