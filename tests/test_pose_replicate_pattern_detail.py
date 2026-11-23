import asyncio
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.pose_replicate_prompts import compile_pose_replicate_prompt


@pytest.mark.parametrize('mode', ['depth', 'skeleton'])
@pytest.mark.parametrize('model,scene', [(False, False), (True, False), (False, True), (True, True)])
@pytest.mark.parametrize('fabric', [False, True])
@pytest.mark.parametrize('custom', [None, '指定模板 {{output_aspect_ratio}}'])
def test_pattern_reference_preserves_existing_numbering(mode, model, scene, fabric, custom):
    args = dict(has_model_subject=model, has_scene=scene, has_fabric_detail=fabric, custom_template=custom)
    original = compile_pose_replicate_prompt(mode, **args)
    actual = compile_pose_replicate_prompt(mode, has_pattern_detail=True, **args)
    assert actual.reference_order[:-1] == original.reference_order
    assert actual.reference_order[-1]['role'] == 'pattern_detail'
    assert actual.final_prompt.startswith(original.final_prompt)
    assert f'图{len(actual.reference_order)}是图' in actual.final_prompt
    assert '调节袢' in actual.final_prompt and '不把侧后袋贴到正面' in actual.final_prompt


@pytest.mark.parametrize('mode', ['depth', 'skeleton'])
def test_endpoint_sends_structure_and_fabric_as_separate_roles(mode):
    from types import SimpleNamespace
    ref = lambda name: main.AIReference(url=f'/assets/{name}.png', kind='image')
    payload = main.PoseReplicateTaskRequest(mode=mode, inputs=main.PoseReplicateInputs(
        pose_reference=ref('target'), control_map=ref('control'), target_image=ref('garment'),
        fabric_detail=ref('fabric'), pattern_detail=ref('side')),
        generation=main.PoseReplicateGeneration(aspect_ratio='3:4'))
    submit = AsyncMock(return_value={'task_id': 'pattern-test', 'status': 'queued'})
    with patch.object(main, 'create_canvas_image_task', submit), patch.object(
        main, 'resolve_image_generation_selection', return_value={'provider_id':'shiying', 'model':'gemini-3-pro-image-preview'}
    ), patch.object(main, 'configured_ecommerce_vision_route', return_value=None), patch.object(
        main, 'read_app_config', return_value={'depth_map_mode':'professional'}
    ), patch.object(main, 'DEPTH_MODEL_MANAGER', SimpleNamespace(public_status=lambda:{'ready':True})):
        asyncio.run(main.create_pose_replicate_task(payload))
    actual = submit.await_args.args[0]
    assert [item.role for item in actual.reference_images] == [
        'pose_reference', 'control_map', 'target_image', 'fabric_detail', 'pattern_detail']
    assert actual.reference_images[-1].url == '/assets/side.png'
    assert actual.reference_images[-1].reference_id == 'pose_pattern_multiview'
    control = actual.reference_images[1]
    assert control.reference_id == ('derived_pose_depth' if mode == 'depth' else '')
    control_contract = main.gemini_reference_role_text(control.model_dump(), 2)
    assert ('不能覆盖新商品' if mode == 'depth' else '关节位置') in control_contract
    assert actual.prompt_context['pattern_detail'] is True
    assert actual.prompt_context['assistant_calls'] == 0
    assert '调节袢' in main.gemini_reference_role_text({'role':'pattern_detail', 'asset_index':5}, 1)


def test_observed_structure_facts_are_bound_to_their_own_views():
    result = compile_pose_replicate_prompt('depth', has_pattern_detail=True,
        pattern_detail_facts={'front':{'fastening':'中央一枚银色主扣'},
                              'detail':{'fastening':'侧腰矩形调节袢，两枚圆形银扣',
                                        'unique_visible_details':['两条分离明线之间为独立长裁片']}})
    assert '图3逐项结构观察' in result.final_prompt
    assert '图4逐项结构观察' in result.final_prompt
    assert '侧腰矩形调节袢，两枚圆形银扣' in result.final_prompt


def test_default_pattern_flow_analyzes_both_views_before_generation():
    ref = lambda name: main.AIReference(url=f'/assets/{name}.png', kind='image')
    payload = main.PoseReplicateTaskRequest(mode='skeleton', inputs=main.PoseReplicateInputs(
        pose_reference=ref('target'), control_map=ref('control'), target_image=ref('garment'),
        pattern_detail=ref('side')), generation=main.PoseReplicateGeneration(aspect_ratio='3:4'))
    analyze = AsyncMock(side_effect=[{'fastening':'中央主扣'}, {'fastening':'侧腰两枚调节扣'}])
    submit = AsyncMock(return_value={'task_id':'facts-test', 'status':'queued'})
    with patch.object(main, 'configured_ecommerce_vision_route', return_value={'provider_id':'vision', 'model':'vision'}), patch.object(
        main, 'analyze_try_on_reference_fact', analyze
    ), patch.object(main, 'create_canvas_image_task', submit), patch.object(
        main, 'resolve_image_generation_selection', return_value={'provider_id':'shiying', 'model':'gemini-3-pro-image-preview'}
    ):
        asyncio.run(main.create_pose_replicate_task(payload))
    assert analyze.await_count == 2
    actual = submit.await_args.args[0]
    assert '侧腰两枚调节扣' in actual.prompt
    assert actual.prompt_context['pattern_analysis']['status'] == 'succeeded'
    assert actual.reference_images[-1].reference_id == 'pose_pattern_multiview'


def test_multiview_reference_preserves_original_fabric_pixels_and_bytes(tmp_path):
    import base64
    from io import BytesIO
    from PIL import Image
    source = tmp_path/'large.jpg'
    Image.new('RGB', (4000, 6000), '#385684').save(source, quality=96)
    before = source.read_bytes()
    with patch.object(main, 'output_file_from_url', return_value=source):
        part = main.gemini_reference_part({'role':'pattern_detail', 'url':'/assets/detail.jpg',
                                          'reference_id':'pose_pattern_multiview'})
    assert part['inlineData']['mimeType'] == 'image/jpeg'
    assert base64.b64decode(part['inlineData']['data']) == before
    with Image.open(BytesIO(base64.b64decode(part['inlineData']['data']))) as sent:
        assert sent.size == (4000, 6000)
    assert source.read_bytes() == before


def test_gemini_preserves_original_fabric_prompt_order_with_new_role():
    captured = {}
    class Response:
        def raise_for_status(self): pass
        def json(self): return {}
    class Client:
        async def __aenter__(self): return self
        async def __aexit__(self, *args): pass
        async def post(self, endpoint, *, headers, json):
            captured.update(json)
            return Response()
    refs = [{'url':'/assets/test.png', 'role':role} for role in
            ['pose_reference','control_map','target_image','pattern_detail']]
    with patch.object(main.httpx, 'AsyncClient', return_value=Client()), patch.object(
        main, 'reference_to_data_url', return_value='data:image/png;base64,dGVzdA=='
    ), patch.object(main, 'api_headers', return_value={}), patch.object(main, 'extract_image', return_value={}):
        asyncio.run(main.generate_gemini_provider_image('STRUCTURE EDIT', '1536x2048',
                    'gemini-3-pro-image-preview', refs, {'base_url':'https://example.test'}))
    parts = captured['contents'][0]['parts']
    assert sum('inlineData' in part for part in parts) == 4
    assert parts[0] == {'text':'STRUCTURE EDIT'}
    assert '版型细节' in parts[-1]['text']
