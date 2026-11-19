import os
import subprocess
import sys
from pathlib import Path


def test_agent_tokens_are_scoped_audited_and_revocable(tmp_path):
    code = '''
import hashlib
from io import BytesIO
from PIL import Image
from fastapi.testclient import TestClient
import main
from canvas_core.accounts import now_ms

origin='https://platform.test'
admin=TestClient(main.app,base_url=origin,headers={'Origin':origin})
with admin:
    code=main.SETUP_TOKEN.path.read_text().strip()
    register='/api/account/register'
    assert admin.post(register,json={'account':'Admin','password':'pw','setup_token':code}).status_code==201
    target=TestClient(main.app,base_url=origin,headers={'Origin':origin})
    uid=target.post(register,json={'account':'Creator','password':'pw'}).json()['account']['account_id']
    base='/api/admin/platform/agent/tokens'
    assert target.get(base).status_code==403
    issued=admin.post(base,json={'name':'演示工具','scopes':['assets:read','assets:write','users:read','users:write',
                    'assessments:read','audit:read']})
    assert issued.status_code==201,issued.text
    item=issued.json()
    raw=item['token']
    assert raw not in admin.get(base).text
    with main.ACCOUNT_STORE.connect() as db:
        row=db.execute('SELECT token_hash FROM agent_tokens WHERE id=?',(item['id'],)).fetchone()
        assert row['token_hash']==hashlib.sha256(raw.encode()).hexdigest()
    agent=TestClient(main.app,base_url=origin,headers={'Authorization':'Bearer '+raw})
    router='/api/agent/v1'
    identity=agent.get(router+'/whoami')
    assert identity.status_code==200,identity.text
    assert identity.json()['data']['name']=='演示工具'
    assert agent.get('/api/admin/accounts').status_code==401
    blocked=agent.get(router+'/providers')
    assert blocked.status_code==403 and blocked.json()['error']['hint']=='providers:read'
    changed=agent.patch(router+'/users/'+uid,json={'disabled':True})
    assert changed.status_code==409 and changed.json()['error']['code']=='confirmation_required'
    dry=agent.patch(router+'/users/'+uid,json={'disabled':True,'dry_run':True})
    assert dry.json()['data']['affected']==1 and not main.ACCOUNT_STORE.account_by_id(uid)['disabled']
    assert router+'/assets/upload' in agent.get(router+'/openapi.json').json()['paths']
    categories=agent.get(router+'/assets/categories').json()['data']['items']
    category=next(item['id'] for item in categories if item['name']=='场景搭配')
    stream=BytesIO()
    Image.new('RGB',(18,20),'blue').save(stream,'PNG')
    response=agent.post(router+'/assets/upload',data={'category_id':category},files=[
                ('files',('sample.png',stream.getvalue(),'image/png'))])
    assert response.status_code==200,response.text
    assert response.json()['data']['items'][0]['review_status']=='approved'
    assert agent.get(router+'/assessments',params={'account_id':uid,'since':'7d','sort':'-overall'}).status_code==200
    audit=agent.get(router+'/audit',params={'actor':'token:'+item['id']}).json()['data']['items']
    assert any(row['action'].startswith('POST ') and row['action'].endswith('/assets/upload') for row in audit),audit
    assert any(row['action'].startswith('GET ') and row['action'].endswith('/assessments') for row in audit),audit
    assert raw not in str(audit)
    with main.ACCOUNT_STORE.connect() as db:
        db.execute('UPDATE agent_tokens SET expires_at=? WHERE id=?',(now_ms()-1,item['id']))
    assert agent.get(router+'/whoami').status_code==401
    assert admin.delete(base+'/'+item['id']).status_code==200
    assert agent.get(router+'/whoami').status_code==401
'''
    env={key:value for key,value in os.environ.items() if not key.startswith(("CANVAS_","API_PROVIDER_"))}
    env.update(CANVAS_RUNTIME_MODE="server",CANVAS_DATA_DIR=str(tmp_path/"data"),CANVAS_DWPOSE_AUTO_DOWNLOAD="0",
               CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result=subprocess.run([sys.executable,"-X","utf8","-c",code],env=env,cwd=Path(__file__).resolve().parents[1],
                          capture_output=True,encoding="utf8",timeout=90)
    assert result.returncode==0,result.stdout+result.stderr
