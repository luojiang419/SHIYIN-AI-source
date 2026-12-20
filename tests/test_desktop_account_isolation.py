"""真实后端验证本机代理与 Web 注册不能切换桌面账号。"""
import os
import subprocess
import sys
from pathlib import Path


def test_desktop_identity_isolated_from_web_and_proxy(tmp_path):
    code = r'''
from concurrent.futures import ThreadPoolExecutor
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from canvas_core.accounts import AccountStore, ACCOUNT_SESSION_COOKIE, DESKTOP_ACCOUNT_SESSION_COOKIE
from canvas_core.auth import AuthManager
import main

desktop = TestClient(main.app, client=('127.0.0.1', 50000))
bootstrap = '/api/auth/bootstrap?token=isolation-test-native'
assert desktop.get(bootstrap, follow_redirects=False).headers['location'] == '/login'
assert desktop.get('/api/account/setup').json()['persistent_login']
assert desktop.post('/api/account/register', json={'account':'本机管理员','password':'pw'}).status_code == 201
admin = desktop.get('/api/account/me').json()['account']
saved = main.ACCOUNT_STORE.desktop_session()[0]
assert desktop.cookies.get(DESKTOP_ACCOUNT_SESSION_COOKIE) == saved
assert desktop.cookies.get(ACCOUNT_SESSION_COOKIE) is None

# 仅本机插件能跟随桌面身份。测试进程不依赖 Windows 的发现文件。
main._PHOTOSHOP_PORT = 3000
panel = TestClient(main.app, client=('127.0.0.1', 50006))
session_url = '/api/photoshop/session'
headers = {'X-Shiying-PS':main._PHOTOSHOP_KEY}
assert panel.get(session_url, headers={'X-Shiying-PS':'invalid'}).status_code == 403
assert panel.get(session_url, headers={**headers,'Origin':'https://example.com'}).status_code == 403
linked = panel.get(session_url,headers=headers).json()
assert set(linked)=={'session','account'} and linked['account']==admin['account']
headers['X-Shiying-Session']=linked['session']
assert panel.get('/api/works/indexed-page',headers=headers).status_code == 200
assert panel.get('/api/providers',headers=headers).status_code == 403
assert panel.post('/api/online-image',headers=headers,json={}).status_code == 403
assert panel.post('/api/photoshop/split',headers=headers,json={'prompt':'no charge','model':'other'}).status_code == 400

web_clients = [
    TestClient(main.app, client=('192.168.1.22', 50001)),
    TestClient(main.app, client=('127.0.0.1', 50002)),
    TestClient(main.app, client=('::1', 50003), headers={'X-Forwarded-For':'192.168.1.23', 'X-Canvas-Client':'desktop'}),
]
def register(pair):
    index, browser = pair
    name = f'网页用户{index}'
    assert not browser.get('/api/account/setup').json()['persistent_login']
    response = browser.post('/api/account/register', json={'account':name,'password':'webpw'})
    assert response.status_code == 201, response.text
    assert 'Max-Age=2592000' in response.headers['set-cookie']
    assert not browser.cookies.get(DESKTOP_ACCOUNT_SESSION_COOKIE)
    assert browser.post('/api/account/login', json={'account':name,'password':'webpw'}).status_code == 200
    return browser.get('/api/account/me').json()['account']
with ThreadPoolExecutor(3) as pool:
    web_accounts = list(pool.map(register, enumerate(web_clients)))
assert main.ACCOUNT_STORE.desktop_session()[0] == saved
assert desktop.get('/api/account/me').json()['account'] == admin
assert desktop.post('/api/account/login', json={'account':'网页用户0','password':'wrong'}).status_code == 401
assert main.ACCOUNT_STORE.desktop_session()[0] == saved

# Web 通用 Cookie 混入桌面后，HTTP/实时连接都必须保持本机身份。
web_token = web_clients[1].cookies.get(ACCOUNT_SESSION_COOKIE)
desktop.cookies.set(ACCOUNT_SESSION_COOKIE, web_token)
assert desktop.get('/api/account/me').json()['account'] == admin
def websocket_account(client):
    with client.websocket_connect('/ws/events') as ws:
        for _ in range(10):
            event = ws.receive_json()
            if event.get('type') == 'connection.ready':
                return event['account']
        raise AssertionError('缺少实时连接身份消息')
assert websocket_account(desktop) == admin
assert websocket_account(web_clients[1]) == web_accounts[1]
assert desktop.get('/api/auth/bootstrap', follow_redirects=False).headers['location'] == '/'
assert desktop.get('/api/account/me').json()['account'] == admin

# 单独丢失桌面账号 Cookie 不能回退到 Web，重新 bootstrap 只恢复已记住的账号。
desktop.cookies.delete(DESKTOP_ACCOUNT_SESSION_COOKIE)
assert desktop.get('/api/account/me').status_code == 401
assert desktop.get('/api/auth/bootstrap', follow_redirects=False).headers['location'] == '/'
assert desktop.get('/api/account/me').json()['account'] == admin

# 代理访问恢复入口不能获得本机账号；Web 退出也不能撤销本机记忆。
for browser in web_clients[1:]:
    assert browser.get('/api/auth/bootstrap', follow_redirects=False).headers['location'] == '/login'
    assert not browser.cookies.get(DESKTOP_ACCOUNT_SESSION_COOKIE)
    assert browser.post('/api/account/logout').status_code == 200
assert main.ACCOUNT_STORE.desktop_session()[1].account_id == admin['account_id']

# 模拟旧版共享 Cookie 的迁移：恢复时换成独立会话，旧 Web 退出不影响桌面。
legacy_token = main.ACCOUNT_STORE.create_session(main.ACCOUNT_STORE.authenticate('本机管理员', 'pw'), persistent=True)
main.ACCOUNT_STORE.remember_desktop_session(legacy_token)
legacy_browser = TestClient(main.app, client=('127.0.0.1', 50004))
legacy_browser.cookies.set(ACCOUNT_SESSION_COOKIE, legacy_token)
assert desktop.get(bootstrap, follow_redirects=False).status_code == 303
assert main.ACCOUNT_STORE.desktop_session()[0] != legacy_token
assert legacy_browser.post('/api/account/logout').status_code == 200
assert desktop.get('/api/account/me').json()['account'] == admin
assert main.ACCOUNT_STORE.desktop_session()[1].account_id == admin['account_id']

# 新后端运行凭据变化；旧 Cookie 必须失效，禁止采用残留 Web 身份。
main.ACCOUNT_STORE = AccountStore(main.ACCOUNT_STORE.data_root)
main.ACCOUNT_STORE.initialize()
main.AUTH_MANAGER = AuthManager(main.DATABASE, 'isolation-next-native')
assert desktop.get('/api/account/me').status_code == 401
with desktop.websocket_connect('/ws/events') as ws:
    try:
        ws.receive_json()
        raise AssertionError('过期宿主会话不应建立连接')
    except WebSocketDisconnect as exc:
        assert exc.code == 4401
assert desktop.get(bootstrap, follow_redirects=False).status_code == 401
bootstrap = '/api/auth/bootstrap?token=isolation-next-native'
assert desktop.get(bootstrap, follow_redirects=False).headers['location'] == '/'
assert desktop.get('/api/account/me').json()['account'] == admin

# 只有桌面手动登录才切换记忆；Web 无论注册谁都不会影响它。
assert desktop.post('/api/account/login', json={'account':'网页用户0','password':'webpw'}).status_code == 200
selected = desktop.get('/api/account/me').json()['account']
assert selected == web_accounts[0]
assert panel.get('/api/works/indexed-page',headers=headers).status_code == 409
assert panel.get(session_url,headers=headers).json()['account']==selected['account']
desktop.cookies.clear()
assert desktop.get(bootstrap, follow_redirects=False).headers['location'] == '/'
assert desktop.get('/api/account/me').json()['account'] == selected
assert desktop.post('/api/account/logout').status_code == 200
assert panel.get(session_url,headers=headers).status_code == 401
assert desktop.get('/api/account/me').status_code == 401
assert main.ACCOUNT_STORE.desktop_session() == ('', None)
assert desktop.get('/api/auth/bootstrap', follow_redirects=False).headers['location'] == '/login'
assert desktop.get('/api/account/me').status_code == 401

# 过期标记下的用户手动 Web 登录仍能完成，但不会覆盖桌面记忆。
browser = TestClient(main.app, client=('127.0.0.1', 50005))
browser.cookies.set(DESKTOP_ACCOUNT_SESSION_COOKIE, 'expired-desktop-cookie', domain='testserver.local', path='/')
assert browser.get('/api/account/me').status_code == 401
assert browser.post('/api/account/login', json={'account':'网页用户1','password':'webpw'}).status_code == 200
assert browser.get('/api/account/me').json()['account'] == web_accounts[1]
assert main.ACCOUNT_STORE.desktop_session() == ('', None)
'''
    environment = {key: value for key, value in os.environ.items()
                   if not key.startswith('API_PROVIDER_') and not key.endswith(('_KEY', '_TOKEN', '_SECRET'))}
    environment.update(LOCALAPPDATA=str(tmp_path), CANVAS_DATA_DIR=str(tmp_path / 'data'), CANVAS_PORTABLE_ROOT=str(tmp_path),
                       CANVAS_RUNTIME_MODE='desktop', CANVAS_PORT='3000', CANVAS_DESKTOP_TOKEN='isolation-test-native')
    result = subprocess.run([sys.executable, '-c', code], cwd=Path(__file__).resolve().parents[1], env=environment,
                            capture_output=True, text=True, timeout=90)
    assert result.returncode == 0, result.stdout + result.stderr
