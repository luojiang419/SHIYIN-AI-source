import asyncio
import base64
import json
from unittest.mock import AsyncMock

import httpx
import pytest

import main


def test_api_list_only_seeds_workbench_and_keeps_manual_cards(monkeypatch, tmp_path):
    app = tmp_path / 'app'
    app.mkdir()
    (app / 'image_studio.py').touch()
    (app / 'image_model_api.py').touch()
    raw = [
        *main.default_api_providers(),
        {'id': 'grsai', 'name': '用户手动添加的 Grsai', 'user_added': True, 'image_models': ['manual-image']},
        {'id': 'custom-api', 'name': '用户自定义', 'image_models': ['custom-image']},
    ]
    monkeypatch.setattr(main.ADMIN_DATABASE, 'load_providers', lambda: raw)
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [tmp_path])
    monkeypatch.setattr(main.minimax_workbench, 'assistant_profiles', lambda _: [])

    providers = main.load_api_providers()
    ids = [item['id'] for item in providers]

    assert ids == [
        'minimax-h3', 'grsai', 'custom-api',
        'minimax-workbench-image', 'minimax-assistant-setup',
    ]
    assert next(item for item in providers if item['id'] == 'grsai')['user_added'] is True
    assert all(item.get('workbench_local') for item in providers if item['id'].startswith('minimax-'))


@pytest.mark.parametrize('installed,remote', [(False, False), (False, True), (True, False), (True, True)])
def test_workbench_cards_match_installation_and_keep_remote_config(monkeypatch, tmp_path, installed, remote):
    app = tmp_path / 'app'
    app.mkdir()
    (app / 'image_studio.py').touch()
    (app / 'minimax_image_workflow.py').touch()
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [tmp_path] if installed else [])
    monkeypatch.setattr(main, 'api_default_provider_ids', lambda: {})
    monkeypatch.setattr(main, 'get_personal_preferences', lambda: {})
    monkeypatch.setattr(main, 'provider_env_key_value', lambda _: '')
    base = 'https://h3.example.com' if remote else main.MINIMAX_H3_LOCAL_BASE_URL
    providers = main.attach_minimax_workbench_providers([main.normalize_provider({
        'id': 'minimax-h3', 'protocol': 'minimax-h3', 'base_url': base,
    })])
    monkeypatch.setattr(main, 'load_api_providers', lambda: providers)
    cards = {item['id']: item for item in main.public_api_providers()}
    runtime = {item['id']: item for item in main.runtime_api_providers()}
    image_id = 'minimax-workbench-image'
    assert (image_id in cards) is installed
    assert cards.keys() == runtime.keys()
    if installed:
        assert cards[image_id]['image_models'] == ['minimax-image', 'qwen-image-2.1']
        assert not cards[image_id]['has_key']
        video_id = 'minimax-h3-workbench' if remote else 'minimax-h3'
        assert cards[video_id]['workbench_local']
        assert runtime[video_id]['video_models'] == ['MiniMax H3']
    if remote:
        assert cards['minimax-h3']['base_url'] == base
        assert not cards['minimax-h3'].get('workbench_local')
    elif not installed:
        assert 'minimax-h3' not in cards
        assert not main.default_api_provider_id('video')


def test_edited_image_settings_are_reused_only_when_workbench_is_installed(monkeypatch, tmp_path):
    (tmp_path / 'app').mkdir()
    (tmp_path / 'app/image_studio.py').touch()
    (tmp_path / 'app/minimax_image_workflow.py').touch()
    saved = main.normalize_provider({'id': 'minimax-workbench-image', 'enabled': False,
                                     'image_models': ['qwen-image-2.1']})
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [tmp_path])
    image = next(p for p in main.attach_minimax_workbench_providers([saved]) if p['id'] == saved['id'])
    assert image['enabled'] is False
    assert image['image_models'] == ['qwen-image-2.1']
    assert image['workbench_model_options'] == ['minimax-image', 'qwen-image-2.1']
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [])
    assert main.attach_minimax_workbench_providers([saved]) == []


@pytest.mark.parametrize('edit', [False, True])
def test_workbench_images_use_discovered_port_without_key(monkeypatch, tmp_path, edit):
    (tmp_path / 'app').mkdir()
    (tmp_path / 'app/image_studio.py').touch()
    reference = tmp_path / 'reference.png'
    reference.write_bytes(b'reference data')
    monkeypatch.setattr(main, 'output_file_from_url', lambda _: str(reference))
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [tmp_path])
    ensure = AsyncMock(return_value='http://127.0.0.1:15775')
    monkeypatch.setattr(main.minimax_workbench, 'ensure_service', ensure)
    monkeypatch.setattr(main, 'provider_env_key_value', lambda _: '')
    provider = next(p for p in main.attach_minimax_workbench_providers([]) if p['id'] == 'minimax-workbench-image')
    monkeypatch.setattr(main, 'get_api_provider', lambda *args, **kwargs: provider)
    client_type = httpx.AsyncClient
    image = base64.b64encode(b'generated image').decode()

    def handler(request):
        assert request.url.port == 15775
        assert 'authorization' not in request.headers
        if edit:
            assert request.url.path == '/v1/images/edits'
            assert b'reference data' in request.content
            assert b'b64_json' in request.content
        else:
            assert request.url.path == '/v1/images/generations'
            payload = json.loads(request.content)
            assert payload['model'] == 'qwen-image-2.1'
            assert payload['response_format'] == 'b64_json'
        return httpx.Response(200, json={'data': [{'b64_json': image}]})

    def client(**kwargs):
        assert kwargs['trust_env'] is False
        return client_type(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(main.httpx, 'AsyncClient', client)
    refs = [{'url': '/output/reference.png'}] if edit else []
    _, result = asyncio.run(main.generate_ai_image('test', '1024x1024', '', 'qwen-image-2.1', refs, provider['id']))
    assert result['data'][0]['b64_json'] == image
    ensure.assert_awaited_once_with([tmp_path], main.MINIMAX_H3_LOCAL_BASE_URL)


def test_assistant_cards_expose_models_without_workbench_credentials(monkeypatch, tmp_path):
    config = tmp_path / 'config'
    config.mkdir()
    (config / 'assistant-providers.json').write_text(json.dumps([
        {'id': 'local', 'name': 'Local', 'defaultModel': 'local-model', 'baseUrl': 'local://assistant'},
        {'id': 'remote', 'name': 'Remote', 'defaultModel': 'remote-model', 'models': ['alternate'],
         'baseUrl': 'https://example.test/v1', 'encryptedKey': 'test-ciphertext', 'apiType': 'OpenAI Responses API'},
        {'id': 'disabled', 'name': 'Disabled', 'defaultModel': 'ignored', 'baseUrl': 'local://assistant', 'enabled': False},
    ]), encoding='utf-8')
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [tmp_path])
    monkeypatch.setattr(main, 'provider_env_key_value', lambda _: '')
    local, remote = [item for item in main.attach_minimax_workbench_providers([]) if item.get('workbench_category')]
    assert local['workbench_chat_local']
    assert local['chat_models'] == ['local-model']
    assert remote['chat_models'] == ['remote-model', 'alternate']
    public = main.public_provider(remote)
    assert 'workbench_assistant' not in public
    assert 'test-ciphertext' not in json.dumps(public)
    modified = {**remote, 'chat_models': ['alternate'], 'enabled': False}
    updated = next(item for item in main.attach_minimax_workbench_providers([modified]) if item['id'] == remote['id'])
    assert updated['chat_models'] == ['alternate']
    assert not updated['enabled']
    monkeypatch.setattr(main, 'api_default_provider_ids', lambda: {})
    monkeypatch.setattr(main, 'load_api_providers', lambda: [local, remote])
    assert main.default_api_provider_id('chat') == local['id']
    assert main.configured_image_prompt_optimizer_route(providers=[local, remote])['provider_id'] == local['id']
    monkeypatch.setattr(main, '_resolve_chat_transport_once', lambda *args: {})
    chosen = main.resolve_chat_transport(local['id'], '', '')
    assert not chosen['_assistant_candidates']
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [])
    assert main.attach_minimax_workbench_providers([modified]) == []


@pytest.mark.parametrize('base, api_type', [('local://assistant', 'OpenAI Chat Completions API'),
                                          ('https://example.test/v1', 'OpenAI Responses API')])
def test_assistant_chat_routes_workbench_profile_without_handling_key(monkeypatch, tmp_path, base, api_type):
    roots = [tmp_path]
    fallback = main.MINIMAX_H3_LOCAL_BASE_URL
    profile = {'root': str(tmp_path), 'source_id': 'profile-id', 'base': base, 'api_type': api_type}
    config = {'id': 'minimax-assistant-test', 'base_url': fallback, 'chat_models': ['assistant-model'],
              'workbench_assistant': profile}
    monkeypatch.setattr(main, 'get_api_provider', lambda *args, **kwargs: config)
    ensure = AsyncMock(return_value='http://127.0.0.1:15775')
    monkeypatch.setattr(main.minimax_workbench, 'ensure_service', ensure)
    messages = [{'role': 'user', 'content': 'ping'}]
    client_type = httpx.AsyncClient

    def handler(request):
        assert request.url.port == 15775
        assert request.url.path == '/api/workbench/command/chat_assistant_api'
        assert json.loads(request.content)['request'] == {
            'providerId': 'profile-id', 'baseUrl': base, 'apiType': api_type,
            'model': 'assistant-model', 'messages': messages,
        }
        assert 'authorization' not in request.headers
        return httpx.Response(200, json='pong')

    def client(**kwargs):
        assert not kwargs['trust_env']
        return client_type(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(main.minimax_workbench.httpx, 'AsyncClient', client)
    transport = main._resolve_chat_transport_once(config['id'], 'old-model', '')
    raw = asyncio.run(main._request_llm_json_once(transport, messages))
    assert main.text_from_llm_response(raw) == 'pong'
    ensure.assert_awaited_once_with(roots, fallback)


def test_workbench_defaults_override_local_api_configuration(monkeypatch, tmp_path):
    app = tmp_path / 'app'
    app.mkdir()
    (app / 'image_studio.py').touch()
    (app / 'image_model_api.py').touch()
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [tmp_path])
    monkeypatch.setattr(main.minimax_workbench, 'assistant_profiles', lambda _: [
        {'id': 'minimax-assistant-remote', 'name': 'Remote', 'base': 'https://example.test', 'models': ['cloud']},
        {'id': 'minimax-assistant-local', 'name': 'Local', 'base': 'local://assistant', 'models': ['local']},
    ])
    explicit = {}
    secrets = {}
    preferences = {}
    monkeypatch.setattr(main, 'api_default_provider_ids', lambda: dict(explicit))
    monkeypatch.setattr(main, 'provider_env_key_value', lambda name: secrets.get(name, ''))
    monkeypatch.setattr(main, 'linkfox_configured_key', lambda: '')
    monkeypatch.setattr(main, 'get_personal_preferences', lambda: preferences)
    presets = [main.normalize_provider(p) for p in main.default_api_providers()]
    providers = main.attach_minimax_workbench_providers(presets)
    auto = {'image': 'minimax-workbench-image', 'video': 'minimax-h3', 'chat': 'minimax-assistant-local'}
    assert main.effective_api_default_provider_ids(providers) == auto
    assert main.resolve_image_generation_selection(providers=providers)['model'] == '工作台默认'
    assert explicit == {}
    manual = main.normalize_provider({'id': 'custom-video', 'base_url': 'http://127.0.0.1:12345', 'video_models': ['video']})
    assert main.effective_api_default_provider_ids(providers + [manual]) == auto
    secrets['grsai'] = 'existing-key'
    assert main.effective_api_default_provider_ids(providers) == auto
    explicit['video'] = 'youyun-h3'
    assert main.effective_api_default_provider_ids(providers) == auto
    preferences['defaultImageProvider'] = 'grsai'
    assert main.preferred_api_provider_id('image', providers) == 'minimax-workbench-image'
    assert main.resolve_image_generation_selection(providers=providers)['provider_id'] == 'minimax-workbench-image'


def test_workbench_default_image_uses_current_default_workflow(monkeypatch):
    provider = {'id': 'minimax-workbench-image', 'base_url': 'http://127.0.0.1:15775'}
    monkeypatch.setattr(main, 'get_api_provider', lambda *args, **kwargs: provider)
    monkeypatch.setattr(main, 'minimax_workbench_image_provider', AsyncMock(return_value=provider))
    monkeypatch.setattr(main.minimax_workbench, 'live_catalog', AsyncMock(return_value={'defaults': {'图片': 'configured-image-workflow'}}))
    client_type = httpx.AsyncClient
    reference = 'data:image/png;base64,dGVzdA=='

    def handler(request):
        assert request.url.path == '/v1/images/generations'
        body = json.loads(request.content)
        assert 'model' not in body
        assert body['workflow_id'] == 'configured-image-workflow'
        assert body['image'] == [reference]
        return httpx.Response(200, json={'data': [{'b64_json': 'dGVzdA=='}]})

    monkeypatch.setattr(main.httpx, 'AsyncClient', lambda **kwargs: client_type(transport=httpx.MockTransport(handler), **kwargs))
    _, raw = asyncio.run(main.generate_ai_image('test', '512x512', '', '工作台默认', [{'url': reference}], provider['id']))
    assert raw['data'][0]['b64_json'] == 'dGVzdA=='


def test_workbench_video_default_leaves_workflow_selection_to_workbench(monkeypatch, tmp_path):
    root = 'http://127.0.0.1:15775'
    monkeypatch.setattr(main.minimax_workbench, 'installed_workbenches', lambda: [tmp_path])
    monkeypatch.setattr(main.minimax_workbench, 'ensure_service', AsyncMock(return_value=root))
    monkeypatch.setattr(main, 'minimax_h3_reference_value', AsyncMock(return_value='image-data'))
    monkeypatch.setattr(main, 'provider_env_key_value', lambda _: '')

    def handler(request):
        assert request.url.path == '/api/generate'
        body = json.loads(request.content)
        assert body['mode'] == 'keyframes'
        assert body['first_frame'] == 'image-data'
        assert 'workflow_id' not in body
        return httpx.Response(200, json={'id': 'test-job'})

    async def submit():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            payload = main.CanvasVideoRequest(prompt='test', model='MiniMax H3', images=[{'url': '/output/image.png'}])
            return await main.submit_minimax_h3_video(client, payload, {'id': 'minimax-h3', 'base_url': root})

    assert asyncio.run(submit())['upstream_task_id'] == 'test-job'
