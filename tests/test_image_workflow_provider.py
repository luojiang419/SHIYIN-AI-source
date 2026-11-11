"""工作流发现、精确选择及实际 OpenAI 请求参数，推理服务隔离。"""
import asyncio
import json
from unittest.mock import patch

import httpx
import pytest

from canvas_core import image_workflow_provider as module


def fixture_model():
    return {'id': 'workflow:custom', 'type': 'image', 'display_name': 'V9 组合', 'metadata': {
        'protocol': 'openai_images', 'ready': True, 'family': 'Krea2', 'default': True,
        'min_request_references': 0, 'max_request_references': 3,
        'parameters': {'steps': {'type': 'integer', 'minimum': 4, 'maximum': 80},
                       'seed': {'type': 'integer', 'minimum': 0, 'maximum': 2**63-1},
                       'advanced': {'type': 'object', 'properties': {'main': {'type': 'object', 'properties': {
                           'cfg': {'type': 'number', 'minimum': 0, 'maximum': 30}}}}}},
        'path': 'private/model.safetensors'}}


@pytest.fixture(autouse=True)
def clear():
    module._catalogs.clear()
    yield
    module._catalogs.clear()


def test_discovery_preserves_config_and_filters_private_fields():
    original = httpx.AsyncClient
    provider = {'id': 'local-qwen-image', 'base_url': 'http://127.0.0.1:8192/v1', 'image_models': ['krea2']}
    seen = []
    def handle(request):
        seen.append(request)
        return httpx.Response(200, json={'data': [fixture_model(), {'id': 'video', 'type': 'video'}]})
    with patch.object(module.httpx, 'AsyncClient', side_effect=lambda **kw: original(transport=httpx.MockTransport(handle), **kw)):
        result = asyncio.run(module.discover(provider, 'secret'))
    assert str(seen[0].url) == 'http://127.0.0.1:8192/v1/models'
    assert result['image_models'] == ['workflow:custom', 'krea2']
    assert provider['image_models'] == ['krea2']
    assert 'private' not in json.dumps(result)
    assert module.enriched(provider, 'different-key') == provider


def test_parameters_and_reference_limits_reject_before_generation():
    provider = {'image_model_details': [fixture_model()]}
    valid = {'steps': 6, 'seed': 2**63-1, 'advanced': {'main': {'cfg': 2}}}
    assert module.prepare(provider, 'workflow:custom', valid, 3) == valid
    for values, count in [({'steps': 3}, 1), ({'seed': True}, 1), ({'unknown': 1}, 1), ({}, 4),
                          ({'advanced': {'main': {'cfg': float('nan')}}}, 1)]:
        with pytest.raises(module.HTTPException):
            module.prepare(provider, 'workflow:custom', values, count)
    assert module.multipart_parameters(valid)['advanced'] == '{"main":{"cfg":2}}'


def test_dynamic_workflow_selection_and_json_request_keep_parameters():
    import main
    provider = {'id': 'local-qwen-image', 'name': '测试工作台', 'enabled': True,
                'base_url': 'http://127.0.0.1:8192', 'image_models': ['krea2'], 'protocol': 'openai'}
    module._catalogs[module.cache_key(provider, '')] = {'updated': 0, 'models': [fixture_model()]}
    seen = {}
    original = httpx.AsyncClient
    def handle(request):
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={'data': [{'b64_json': 'AQID'}]})
    with patch.object(main, 'provider_env_key_value', return_value=''), \
         patch.object(main, 'get_api_provider', return_value=module.enriched(provider, '')), \
         patch.object(main.httpx, 'AsyncClient', side_effect=lambda **kw: original(transport=httpx.MockTransport(handle), **kw)):
        result, _ = asyncio.run(main.generate_ai_image('茶杯', '512x512', 'auto', 'workflow:custom',
            provider_id='local-qwen-image', generation_parameters={'steps': 6, 'seed': 42}))
    assert result['type'] == 'b64'
    assert seen['model'] == 'workflow:custom' and seen['steps'] == 6 and seen['seed'] == 42
