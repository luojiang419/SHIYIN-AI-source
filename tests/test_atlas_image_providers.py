"""平台枚举、宿主通道路由与参考/尺寸契约，不访问真实图片服务。"""
import ast
import asyncio
import base64
import copy
import io
import os
import tempfile
import unittest
import urllib.parse
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import HTTPException
from PIL import Image

from canvas_core.atlas import ai_provider, edit_jobs
from canvas_core.atlas.shiyin_bridge import create_router


class AtlasImageProvidersTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.previous_jobs = dict(edit_jobs._runtime)
        self.previous_ai = dict(ai_provider._runtime)
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(self.restore)
        self.providers = [
            {'id':'shiying','name':'拾影','protocol':'gemini','image_models':['gemini-image']},
            {'id':'openai','name':'OpenAI编辑','protocol':'openai','image_models':['gpt-image-2','other-image']},
            {'id':'volcengine','name':'火山','protocol':'volcengine','image_models':['seedream']},
            {'id':'local-qwen-image','name':'本地Qwen','protocol':'openai','image_models':['qwen-image']},
            {'id':'codex','name':'CLI图片','protocol':'codex','image_models':['cli-image']},
            {'id':'disabled','name':'已禁用','protocol':'openai','enabled':False,'image_models':['disabled-image']},
            {'id':'unconfigured','name':'待配置','protocol':'openai','image_models':['pending-image']},
            {'id':'chat-only','chat_models':['chat-model']},
            {'id':'mixed','protocol':'openai','image_models':['openai-image','gemini-override']},
        ]
        self.generator = Mock(return_value=self.png())
        self.configure()

    def restore(self):
        edit_jobs._runtime.clear();edit_jobs._runtime.update(self.previous_jobs)
        ai_provider._runtime.clear();ai_provider._runtime.update(self.previous_ai)

    def png(self):
        out=io.BytesIO();Image.new('RGB',(8,8),'blue').save(out,format='PNG');return out.getvalue()

    def configure(self):
        def readiness(p):
            reason='平台已禁用' if p.get('enabled') is False else '未配置 API Key' if p['id']=='unconfigured' else ''
            return {'ready':not reason,'reason':reason}
        return create_router(data_root=lambda:self.root,provider=lambda pid:next(p for p in self.providers if p['id']==pid),
            provider_key=lambda pid:'secret-test-only' if pid not in ['local-qwen-image','local-gemini','codex','unconfigured'] else '',
            providers=lambda:self.providers,image_protocol=lambda p,m:'gemini' if m=='gemini-override' else p['protocol'],
            image_readiness=readiness,generate_image=self.generator)

    def test_all_image_providers_and_models_are_visible_without_exposing_keys(self):
        cap=ai_provider.capabilities();options={p['id']:p for p in cap['generation_options']}
        self.assertEqual(set(options),{p['id'] for p in self.providers if p.get('image_models')})
        self.assertEqual(options['mixed']['models'],['openai-image','gemini-override'])
        self.assertTrue(options['local-qwen-image']['configured'])
        self.assertTrue(options['codex']['configured'])
        self.assertFalse(options['disabled']['configured'])
        self.assertEqual(options['disabled']['unavailable_reason'],'平台已禁用')
        self.assertFalse(options['unconfigured']['configured'])
        self.assertNotIn('secret-test-only',str(cap))
        self.assertTrue(cap['all_image_providers'])

    def test_analysis_does_not_reuse_image_generation_endpoint_and_reports_capacity(self):
        self.providers[0]['image_generation_endpoint']='/v1/images/generations'
        image=self.root/'locator.png';image.write_bytes(self.png())
        response=httpx.Response(429,json={'error':{'message':'upstream saturated'}})
        with patch('canvas_core.atlas.shiyin_bridge.httpx.post',return_value=response) as request:
            with self.assertRaises(ai_provider.ProviderError) as caught:
                ai_provider.analyze(image,'定位裤装',response_schema={'type':'OBJECT'})
        self.assertEqual(caught.exception.code,'analysis_busy')
        self.assertIn('/v1beta/models/gemini-2.5-flash:generateContent',request.call_args.args[0])
        self.assertEqual(request.call_count,1)

    def test_non_gemini_routes_to_host_once_and_keeps_selected_settings(self):
        images=[self.root/'original.png',self.root/'guide.png',self.root/'reference.png']
        for p in images:p.write_bytes(self.png())
        with patch('canvas_core.atlas.shiyin_bridge.httpx.post') as gemini:
            for pid,model in [('openai','gpt-image-2'),('volcengine','seedream'),('local-qwen-image','qwen-image'),('codex','cli-image'),('mixed','openai-image')]:
                settings={'provider_id':pid,'model':model,'resolution':'4K'}
                generated=ai_provider.generate('只调整颜色',images,'3:4',self.root/pid,settings)
                self.assertEqual(generated.read_bytes(),self.png())
                self.generator.assert_called_with('只调整颜色',images,'3:4','4K',settings)
            self.assertEqual(self.generator.call_count,5);gemini.assert_not_called()

    def test_unavailable_or_wrong_model_is_rejected_before_host_call(self):
        validate=edit_jobs._runtime['validate_generation_settings']
        for pid,model in [('disabled','disabled-image'),('unconfigured','pending-image'),('openai','gemini-image'),('removed','anything')]:
            with self.assertRaises(HTTPException):validate(pid,model)
        self.generator.assert_not_called()

    def test_timeout_preserves_unknown_state_and_never_retries(self):
        self.generator.side_effect=httpx.ReadTimeout('isolated timeout')
        with self.assertRaises(ai_provider.ProviderError) as raised:
            ai_provider.generate('test',[],'1:1',self.root/'failed',{'provider_id':'openai','model':'gpt-image-2'})
        self.assertTrue(raised.exception.uncertain);self.assertEqual(self.generator.call_count,1)

    def test_per_model_gemini_override_uses_original_gemini_transport(self):
        with patch('canvas_core.atlas.shiyin_bridge.httpx.post',return_value=Mock(
            raise_for_status=lambda:None,json=lambda:{'candidates':[{'content':{'parts':[{'inlineData':{'data':base64.b64encode(self.png()).decode()}}]}}]})) as request:
            ai_provider.generate('test',[],'4:3',self.root/'override',{'provider_id':'mixed','model':'gemini-override'})
        request.assert_called_once();self.generator.assert_not_called()

    def test_gemini_http_failures_preserve_status_without_response_secrets_or_retry(self):
        for code in [400, 401, 403, 404, 408, 413, 429, 500, 503]:
            with self.subTest(code=code):
                response=httpx.Response(code,request=httpx.Request('POST','https://private.example/secret-test-only'),
                                        json={'error':{'message':'secret-test-only upstream detail'}})
                with patch('canvas_core.atlas.shiyin_bridge.httpx.post',return_value=response) as request:
                    with self.assertRaises(ai_provider.ProviderError) as raised:
                        ai_provider.generate('test',[],'1:1',self.root/str(code),{'provider_id':'shiying','model':'gemini-image'})
                self.assertIn(f'HTTP {code}',str(raised.exception))
                self.assertNotIn('secret-test-only',str(raised.exception))
                self.assertNotIn('private.example',str(raised.exception))
                self.assertEqual(raised.exception.uncertain,code>=500 or code==408)
                request.assert_called_once()

    def test_gemini_connection_and_invalid_response_remain_uncertain_without_retry(self):
        for error in [httpx.ConnectError('secret-test-only'), httpx.ReadTimeout('secret-test-only'), ValueError('secret-test-only')]:
            with self.subTest(error=type(error).__name__):
                with patch('canvas_core.atlas.shiyin_bridge.httpx.post',side_effect=error) as request:
                    with self.assertRaises(ai_provider.ProviderError) as raised:
                        ai_provider.generate('test',[],'1:1',self.root/'unknown',{'provider_id':'shiying','model':'gemini-image'})
                self.assertTrue(raised.exception.uncertain)
                self.assertNotIn('secret-test-only',str(raised.exception))
                request.assert_called_once()

    def test_gemini_no_image_reports_safe_reason_and_rejects_invalid_base64(self):
        cases=[({'promptFeedback':{'blockReason':'SAFETY'}},'安全检查',False),
               ({'candidates':[{'content':{'parts':[{'text':'secret-test-only'}]},'finishReason':'NO_IMAGE'}]},'未生成图片',False),
               ({'candidates':[{'content':{'parts':[{'inlineData':{'data':'invalid!!'}}]}}]},'响应格式无效',True),
               ([], '响应格式无效', True)]
        for payload,message,uncertain in cases:
            with self.subTest(payload=payload):
                response=httpx.Response(200,request=httpx.Request('POST','https://example.test'),json=payload)
                with patch('canvas_core.atlas.shiyin_bridge.httpx.post',return_value=response) as request:
                    with self.assertRaises(ai_provider.ProviderError) as raised:
                        ai_provider.generate('test',[],'1:1',self.root/'no-image',{'provider_id':'shiying','model':'gemini-image'})
                self.assertIn(message,str(raised.exception));self.assertNotIn('secret-test-only',str(raised.exception))
                self.assertEqual(raised.exception.uncertain,uncertain);request.assert_called_once()

    def test_keyless_gemini_uses_host_readiness_and_omits_auth_header(self):
        self.providers.append({'id':'local-gemini','protocol':'gemini','base_url':'http://127.0.0.1:9000','image_models':['local-image']})
        with patch('canvas_core.atlas.shiyin_bridge.httpx.post',return_value=Mock(
            raise_for_status=lambda:None,json=lambda:{'candidates':[{'content':{'parts':[{'inlineData':{'data':base64.b64encode(self.png()).decode()}}]}}]})) as request:
            result=ai_provider.generate('test',[],'1:1',self.root/'local-gemini',{'provider_id':'local-gemini','model':'local-image'})
        self.assertEqual(result.read_bytes(),self.png());self.assertEqual(request.call_args.kwargs['headers'],{})
        self.generator.assert_not_called()

    def test_host_adapter_uses_common_generator_with_ordered_references_and_no_fallback(self):
        # 仅加载目标函数，避免导入整个宿主及触碰真实账号数据。
        main=Path(__file__).resolve().parents[1]/'main.py'
        tree=ast.parse(main.read_text(encoding='utf-8'))
        function=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='generate_atlas_provider_image')
        result=self.root/'generated.png';result.write_bytes(self.png())
        provider=copy.deepcopy(self.providers[1]);gen=AsyncMock(return_value=({'type':'b64','value':base64.b64encode(self.png()).decode()},{}))
        save=AsyncMock(return_value='/assets/output/generated.png')
        scope={'asyncio':asyncio,'Path':Path,'HTTPException':HTTPException,'get_api_provider_exact':Mock(return_value=provider),
            'image_generation_readiness':lambda p:{'ready':True,'reason':''},'media_url_from_path':lambda p:'/assets/output/'+Path(p).name,
            'generate_ai_image':gen,'save_ai_image_to_output':save,'output_file_from_url':lambda u:str(result)}
        exec(compile(ast.Module(body=[function],type_ignores=[]),str(main),'exec'),scope)
        images=[self.root/'source.png',self.root/'guide.png',self.root/'ref.png']
        actual=scope['generate_atlas_provider_image']('test',images,'3:4','4K',{'provider_id':'openai','model':'gpt-image-2'})
        self.assertEqual(actual,self.png());args,kwargs=gen.call_args
        self.assertEqual(args[1],'3072x4096');self.assertEqual(args[3],'gpt-image-2');self.assertEqual(args[5],'openai')
        self.assertEqual([r['url'] for r in args[4]],['/assets/output/source.png','/assets/output/guide.png','/assets/output/ref.png'])
        self.assertEqual(kwargs,{'allow_edit_endpoint_fallback':False,'semantic_mask':True});gen.assert_awaited_once()
        scope['get_api_provider_exact'].assert_called_once_with('openai')

    def test_host_headers_allow_keyless_services_and_keep_configured_auth(self):
        main=Path(__file__).resolve().parents[1]/'main.py'
        function=next(n for n in ast.parse(main.read_text(encoding='utf-8')).body if isinstance(n,ast.FunctionDef) and n.name=='api_headers')
        scope={'os':os,'urllib':urllib,'HTTPException':HTTPException,'provider_key_env':lambda pid:'ATLAS_HTTP_TEST_KEY',
            'provider_env_key_value':lambda pid:os.getenv('ATLAS_HTTP_TEST_KEY',''),
            'is_loopback_address':lambda host:host in ['127.0.0.1','localhost','::1'],
            'effective_protocol':lambda p,m:p['protocol'],'bearer_auth_value':lambda key:'Bearer '+key}
        exec(compile(ast.Module(body=[function],type_ignores=[]),str(main),'exec'),scope)
        with patch.dict(os.environ,{'ATLAS_HTTP_TEST_KEY':''}):
            for protocol in ['openai','gemini']:
                provider={'id':'custom-local','protocol':protocol,'base_url':'http://127.0.0.1:9000'}
                self.assertEqual(scope['api_headers'](provider=provider),{'Accept':'application/json','Content-Type':'application/json'})
                for url in ['https://example.test','http://127.0.0.1.evil.test']:
                    self.assertEqual(scope['api_headers'](provider={**provider,'base_url':url}),
                                     {'Accept':'application/json','Content-Type':'application/json'})
        with patch.dict(os.environ,{'ATLAS_HTTP_TEST_KEY':'configured-key'}):
            remote={'id':'remote','protocol':'openai','base_url':'https://example.test'}
            self.assertEqual(scope['api_headers'](provider=remote)['Authorization'],'Bearer configured-key')
            self.assertEqual(scope['api_headers'](provider={**remote,'protocol':'gemini'})['x-goog-api-key'],'configured-key')


if __name__=='__main__':unittest.main()
