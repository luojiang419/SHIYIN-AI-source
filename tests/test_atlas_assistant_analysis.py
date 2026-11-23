import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import httpx
from PIL import Image

from canvas_core.atlas.assistant_analysis import create_assistant_analyzer
from canvas_core.atlas.ai_provider import ProviderError


class AssistantAnalysisTests(unittest.TestCase):
    def test_bridge_uses_configured_assistant_without_shiying_key(self):
        from canvas_core.atlas import ai_provider, edit_jobs
        from canvas_core.atlas.shiyin_bridge import create_router
        old_ai,old_jobs=dict(ai_provider._runtime),dict(edit_jobs._runtime)
        analyze=Mock(return_value={'confidence': .95})
        try:
            create_router(data_root=lambda:Path('.'),provider=lambda _: {},provider_key=lambda _: '',
                          providers=lambda: [],image_protocol=lambda *_:'openai',analyze_image=analyze,
                          analysis_route=lambda:{'provider_id':'assistant','model':'configured-vlm'})
            self.assertEqual(ai_provider.capabilities()['analysis_model'],'configured-vlm')
            self.assertEqual(ai_provider.capabilities()['analysis_provider'],'assistant')
            schema={'type':'OBJECT'}
            self.assertEqual(ai_provider.analyze(Path('image.png'),'定位',response_schema=schema),{'confidence':.95})
            analyze.assert_called_once_with(Path('image.png'),'定位',[],response_schema=schema)
        finally:
            ai_provider._runtime.clear();ai_provider._runtime.update(old_ai)
            edit_jobs._runtime.clear();edit_jobs._runtime.update(old_jobs)

    def test_selected_model_images_and_no_retry(self):
        route = Mock(return_value={'provider_id': 'assistant', 'model': 'configured-vlm'})
        transport = Mock(return_value={'protocol': 'responses'})
        request = AsyncMock(return_value={'output': 'provider result'})
        value = {'box_2d': [200, 100, 900, 800], 'positive_points': [[400, 500]], 'confidence': .9}
        extract = Mock(return_value='```json\n' + json.dumps(value) + '\n```')
        analyze = create_assistant_analyzer(route, transport, request, extract)
        with tempfile.TemporaryDirectory() as directory:
            one, two = Path(directory)/'one.png', Path(directory)/'two.png'
            Image.new('RGB',(239,548)).save(one);two.write_bytes(b'second')
            self.assertEqual(analyze(one, '定位服装', [two]), value)
        transport.assert_called_once_with('assistant', 'configured-vlm', '')
        messages = request.call_args.args[1]
        self.assertIn('定位服装', messages[0]['content'][0]['text'])
        self.assertIn('239 pixels wide and 548 pixels high', messages[0]['content'][0]['text'])
        self.assertTrue(messages[0]['content'][1]['image_url']['url'].startswith('data:image/png;base64,'))
        self.assertTrue(messages[0]['content'][2]['image_url']['url'].endswith('c2Vjb25k'))
        self.assertEqual(request.call_args.kwargs, {'retry_524': 0})
        extract.assert_called_once_with({'output': 'provider result'}, 'responses')

    def test_missing_assistant_does_not_send(self):
        request = AsyncMock()
        analyze=create_assistant_analyzer(lambda:None, Mock(), request, Mock())
        with self.assertRaises(ProviderError) as caught:analyze(Path('missing'), '', [])
        self.assertEqual(caught.exception.code, 'analysis_auth')
        request.assert_not_called()

    def test_failure_classification_hides_upstream_body(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'image.png';Image.new('RGB',(8,8)).save(path)
            for status,code in [(401,'analysis_auth'),(429,'analysis_busy'),(500,'analysis_unavailable')]:
                response=httpx.Response(status,request=httpx.Request('POST','https://example.test'),text='private-key')
                request=AsyncMock(side_effect=httpx.HTTPStatusError('private-key',request=response.request,response=response))
                analyze=create_assistant_analyzer(lambda:{'provider_id':'a','model':'b'},lambda *args:{'protocol':'chat_completions'},request,Mock())
                with self.assertRaises(ProviderError) as caught:analyze(path,'',[])
                self.assertEqual(caught.exception.code,code)
                self.assertNotIn('private-key',str(caught.exception))
                request.assert_awaited_once()

if __name__=='__main__':unittest.main()
