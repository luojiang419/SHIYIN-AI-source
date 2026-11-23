"""仅本机、独立数据目录的真实页面与共享文本编辑器验收入口。"""
from pathlib import Path
import json
import os
import secrets
import sys

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / '.codex-tmp/text-focus-validation'
DATA = WORK / 'data'
DATA.mkdir(parents=True, exist_ok=True)
manifest = DATA / 'manifest.json'
if not manifest.exists():
    manifest.write_text(json.dumps({'schema_version': 1, 'migration': {'version': 1, 'status': 'complete'}}), encoding='utf-8')
os.environ.update(CANVAS_APP_ROOT=str(ROOT), CANVAS_DATA_DIR=str(DATA),
                  CANVAS_PORTABLE_ROOT=str(WORK), CANVAS_DEPTH_AUTO_DOWNLOAD='0',
                  CANVAS_DWPOSE_AUTO_DOWNLOAD='0')
sys.path.insert(0, str(ROOT))
from fastapi import HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
import main

app = main.app
account = main.ACCOUNT_STORE.register('textcheck' + secrets.token_hex(4), secrets.token_urlsafe(24), allow_admin_setup=True)
main.PUBLIC_HTTP_PATHS.add('/text-focus-check')


@app.get('/text-focus-check')
def entry(request: Request):
    if request.client.host not in {'127.0.0.1', '::1'}:
        raise HTTPException(404)
    response = RedirectResponse('/text-focus-fixture')
    response.set_cookie(main.ACCOUNT_SESSION_COOKIE, main.ACCOUNT_STORE.create_session(account), httponly=True, samesite='strict')
    return response


@app.get('/text-focus-fixture', response_class=HTMLResponse)
def fixture():
    return (ROOT / 'tests/support/text_focus_fixture.html').read_text(encoding='utf-8')


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='127.0.0.1', port=8979)
