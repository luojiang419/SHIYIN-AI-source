import os
import subprocess
import sys
from pathlib import Path


def test_platform_catalog_and_generation_enforce_model_visibility(tmp_path):
    code = '''
import asyncio
from fastapi import HTTPException
from fastapi.testclient import TestClient
import main
from canvas_core.account_storage import account_scope

origin = 'https://platform.test'
admin = TestClient(main.app, base_url=origin, headers={'Origin': origin})
with admin:
    token = main.SETUP_TOKEN.path.read_text().strip()
    assert admin.post('/api/account/register', json={'account':'Admin','password':'pw','setup_token':token}).status_code == 201
    provider = {
        'id':'team-image', 'name':'Team Image', 'protocol':'gemini', 'base_url':'https://provider.invalid',
        'api_key':'test-key-unique-nonproduction', 'image_models':['Visible','Hidden'], 'chat_models':['ChatHidden'],
        'video_models':['VideoHidden'], 'user_visible_models':['Visible'],
    }
    response = admin.put('/api/providers/cards/team-image', json=provider)
    assert response.status_code == 200, response.text
    assert 'test-key-unique-nonproduction' not in response.text
    assert response.json()['provider']['user_visible_models'] == ['Visible']
    user = TestClient(main.app, base_url=origin, headers={'Origin': origin})
    account = user.post('/api/account/register',json={'account':'Creator','password':'pw'}).json()['account']
    for path in ['/api/providers','/static/api-settings.html','/api/app-settings','/static/admin-console.html']:
        assert user.get(path).status_code == 403, path
    result = user.get('/api/runtime/providers')
    assert result.ok if hasattr(result, 'ok') else result.is_success, result.text
    item = next(item for item in result.json()['providers'] if item['id']=='team-image')
    assert item['image_models']==['Visible']
    assert item['chat_models']==[] and item['video_models']==[]
    assert 'base_url' not in item and 'api_key' not in item and 'key_preview' not in item
    assert user.get('/api/runtime/image-models/team-image').json()['provider']['image_models']==['Visible']
    assert 'Hidden' not in user.get('/api/runtime/config').text
    assert 'Hidden' not in user.get('/api/models').text
    assert 'Hidden' in admin.get('/api/runtime/providers').text
    with account_scope(account['account_id']):
        for action in [
            lambda: asyncio.run(main.generate_ai_image('demo','1024x1024','auto','Hidden',provider_id='team-image')),
            lambda: main.resolve_chat_transport('team-image','ChatHidden',''),
            lambda: asyncio.run(main.generate_canvas_video(main.CanvasVideoRequest(prompt='demo',model='VideoHidden',provider_id='team-image'))),
        ]:
            try:
                action()
            except HTTPException as error:
                assert error.status_code==403, error
            else:
                raise AssertionError('hidden model allowed')
    assert user.post('/api/platform/provider-errors').status_code==202
    assert admin.get('/api/admin/platform/overview').json()['provider_errors_24h']==1
'''
    environment = {key: value for key, value in os.environ.items() if not key.startswith(("CANVAS_", "API_PROVIDER_"))}
    environment = {key: value for key, value in environment.items() if not key.endswith(("_KEY", "_TOKEN", "_SECRET"))}
    environment.update(CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
                       CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result = subprocess.run([sys.executable, "-X", "utf8", "-c", code], env=environment,
                            cwd=Path(__file__).resolve().parents[1], capture_output=True, encoding="utf8", timeout=90)
    assert result.returncode == 0, result.stdout + result.stderr
