import os
import subprocess
import sys
from pathlib import Path

import pytest
from starlette.requests import Request

from canvas_core.platform.config import PlatformConfig
from canvas_core.platform.proxy import ClientConnection


def connection(peer, **headers):
    return Request({
        "type": "http", "client": (peer, 1000), "server": ("studio.local", 80),
        "scheme": "http", "path": "/", "headers": [
            (name.replace("_", "-").encode(), value.encode()) for name, value in headers.items()
        ],
    })


def test_forwarding_is_applied_only_to_trusted_peer():
    inspector = ClientConnection(PlatformConfig(), server=True)
    forwarded = dict(x_forwarded_for="192.0.2.7, 198.51.100.3, ::1", x_forwarded_proto="https")
    untrusted = connection("192.0.2.8", **forwarded)
    assert inspector.client_ip(untrusted) == "192.0.2.8"
    assert inspector.client_scheme(untrusted) == "http"
    trusted = connection("127.0.0.1", **forwarded)
    assert inspector.client_ip(trusted) == "198.51.100.3"
    assert inspector.client_scheme(trusted) == "https"
    assert not inspector.is_local_request(trusted)
    assert inspector.is_local_request(connection("127.0.0.1"))
    malformed = connection("127.0.0.1", x_forwarded_for="192.0.2.7, bad")
    assert inspector.client_ip(malformed) == "127.0.0.1"
    assert not inspector.is_local_request(malformed)


@pytest.mark.parametrize("origin, expected", [
    ("https://studio.local", True),
    ("https://studio.local:443", True),
    ("http://studio.local", False),
    ("https://untrusted.local", False),
    ("null", False),
    ("https://studio.local/other", False),
])
def test_origin_uses_the_trusted_external_scheme(origin, expected):
    inspector = ClientConnection(PlatformConfig(), server=True)
    request = connection("127.0.0.1", host="studio.local", x_forwarded_proto="https", origin=origin)
    assert inspector.origin_allowed(request) is expected


def test_platform_config_defaults_and_roundtrip(tmp_path):
    assert PlatformConfig.load(tmp_path, server=True).enabled
    assert not PlatformConfig.load(tmp_path, server=False).enabled
    config = PlatformConfig(enabled=False, public_base_url="https://Studio.Local:443/")
    config.save(tmp_path)
    assert PlatformConfig.load(tmp_path, server=True) == config
    assert config.public_base_url == "https://studio.local"


def test_full_server_account_flow(tmp_path):
    code = '''
import os
import time
from fastapi.testclient import TestClient
import main

origin = 'https://studio.local'
def browser(ip):
    return TestClient(main.app, base_url=origin, client=('127.0.0.1', 54000),
                      headers={'Origin': origin, 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https'})

assert main.RUNTIME_OPTIONS.mode == 'server'
assert main.RUNTIME_OPTIONS.host == '127.0.0.1'
admin = browser('192.0.2.1')
with admin:
    status = admin.get('/api/runtime/capabilities').json()
    assert status['platform']['enabled'] and not status['desktop_updater']
    assert admin.get('/api/account/setup').json()['needs_setup_token']
    assert admin.get('/api/auth/bootstrap').status_code == 403
    register = '/api/account/register'
    assert admin.post(register, json={'account': 'Admin1', 'password': 'one'}).status_code == 403
    assert admin.post(register, headers={'Origin': 'https://untrusted.local'},
                      json={'account': 'Admin1', 'password': 'one'}).status_code == 403
    token = main.SETUP_TOKEN.path.read_text().strip()
    expired = time.time() - 86401
    os.utime(main.SETUP_TOKEN.path, (expired, expired))
    creds = {'account': 'Admin1', 'password': 'one', 'setup_token': token}
    assert admin.post(register, json=creds).status_code == 403
    main.SETUP_TOKEN.initialize()
    creds['setup_token'] = main.SETUP_TOKEN.path.read_text().strip()
    assert creds['setup_token'] != token
    response = admin.post(register, json=creds)
    assert response.status_code == 201, response.text
    cookie = response.headers['set-cookie']
    assert all(item in cookie for item in ('Secure', 'HttpOnly', 'SameSite=strict', 'Max-Age=1209600'))
    assert not main.SETUP_TOKEN.path.exists()
    assert admin.post(register, json=dict(creds, account='Admin2')).status_code == 403
    assert not admin.get('/api/account/setup').json()['needs_setup_token']
    assert admin.delete('/api/admin/accounts/admin').status_code == 400

    user = browser('192.0.2.2')
    visitor = browser('192.0.2.3')
    cases = [user, visitor, browser('192.0.2.4')]
    for index, client in enumerate(cases):
        response = client.post(register, json={'account': f'User{index}', 'password': 'initial'})
        assert response.status_code == 201, response.text
        assert not response.json()['account']['is_admin']
        assert client.get('/api/providers').status_code == 403
    assert user.get('/api/admin/accounts').status_code == 403
    assert user.get('/api/local-assets').status_code == 403
    assert user.get('/api/codex/status').status_code == 404
    assert user.get('/api/admin/usage').status_code == 403
    owner = user.get('/api/account/me').json()['account']['account_id']
    accounts = admin.get('/api/admin/accounts').json()['accounts']
    assert len(accounts) == 4
    assert all('password' not in row and 'password_hash' not in row for row in accounts)
    assert len(admin.get('/api/admin/accounts?q=user&limit=1').json()['accounts']) == 1
    assert admin.get('/api/admin/accounts?q=user&limit=1').json()['next_cursor']
    assert 'today_usage' in accounts[0] and 'works_count' in accounts[0]
    assert user.put('/api/account/profile', json={'display_name': '样片编辑\\x00'}).json()['display_name'] == '样片编辑'
    response = admin.post(f'/api/admin/accounts/{owner}/reset-password')
    password = response.json()['temporary_password']
    assert len(password) == 12 and response.headers['cache-control'] == 'no-store'
    assert user.get('/api/account/me').status_code == 401
    login = '/api/account/login'
    data = {'account': 'User0', 'password': password}
    assert user.post(login, json=data).json()['account']['must_change_password']
    secondary = browser('192.0.2.8')
    assert secondary.post(login, json=data).status_code == 200
    assert user.get('/api/canvases').json()['code'] == 'password_change_required'
    assert user.get('/login', follow_redirects=False).status_code == 200
    assert user.post('/api/account/password', json={'old_password': 'bad', 'new_password': 'new'}).status_code == 403
    assert user.post('/api/account/password', json={'old_password': password, 'new_password': 'new'}).status_code == 200
    assert secondary.get('/api/account/me').status_code == 401
    assert user.get('/api/canvases').status_code == 200
    assert admin.delete(f'/api/admin/accounts/{owner}').status_code == 200
    assert user.get('/api/account/me').status_code == 401
    assert user.post(login, json={'account': 'User0', 'password': 'new'}).status_code == 401
    assert main.ACCOUNT_STORE.account_layout(owner).root.exists()
    assert main.ACCOUNT_STORE.account_by_id(owner)['deleted_at']
    assert not any(row['id'] == owner for row in admin.get('/api/admin/accounts').json()['accounts'])
    assert admin.post(f'/api/admin/accounts/{owner}/purge', json={'confirm': True, 'account': 'User0'}).status_code == 400
    with main.ACCOUNT_STORE.connect() as db:
        db.execute('UPDATE accounts SET deleted_at=? WHERE id=?', (int(time.time()*1000) - 31*86400000, owner))
    assert admin.post(f'/api/admin/accounts/{owner}/purge', json={'confirm': True, 'account': 'User1'}).status_code == 400
    assert admin.post(f'/api/admin/accounts/{owner}/purge', json={'confirm': True, 'account': 'User0'}).status_code == 200
    assert not main.ACCOUNT_STORE.account_layout(owner).root.exists()
    audit = admin.get('/api/admin/audit').json()['items']
    assert any(item['status'] == 401 and item['action'] == 'POST /api/account/login' for item in audit)
    assert password not in str(audit)

    throttled = browser('192.0.2.17')
    for index in range(10):
        assert throttled.post(register, json={'account': f'Limit{index}', 'password': 'p'}).status_code == 201
    assert throttled.post(register, json={'account': 'LimitLast', 'password': 'p'}).status_code == 429
    assert browser('192.0.2.18').post(register, json={'account': 'LimitOther', 'password': 'p'}).status_code == 201
'''
    environment = {
        key: value for key, value in os.environ.items()
        if not key.startswith(("CANVAS_", "API_PROVIDER_")) and not key.endswith(("_KEY", "_TOKEN", "_SECRET"))
    }
    environment.update(
        CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
        CANVAS_PORTABLE_ROOT=str(tmp_path), CANVAS_DWPOSE_AUTO_DOWNLOAD="0",
        CANVAS_DEPTH_AUTO_DOWNLOAD="0",
    )
    result = subprocess.run(
        [sys.executable, "-X", "utf8", "-c", code], env=environment,
        cwd=Path(__file__).resolve().parents[1], capture_output=True, encoding="utf8", timeout=90,
    )
    assert result.returncode == 0, result.stdout + result.stderr
