import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from canvas_core.platform.store import PlatformStore


ROOT = Path(__file__).resolve().parents[1]


def test_existing_style_data_migrates_into_default_brand(tmp_path):
    old_migrations = tmp_path / "old-migrations"
    old_migrations.mkdir()
    for file in (ROOT / "canvas_core/platform/migrations").glob("*.sql"):
        if file.name < "0007":
            shutil.copy2(file, old_migrations / file.name)
    legacy = PlatformStore(tmp_path / "data", old_migrations)
    legacy.initialize()
    with legacy.write() as db:
        db.execute("INSERT INTO style_sources VALUES(?,?,?,?,?,?,?,?)",
                   ("1" * 32, "legacy-scope", "旧来源", "[]", "柔光", "保留", "admin", 1))
        db.execute("INSERT INTO style_templates(id,brand_id,name,tags_json,status,source_id,draft_json,"
                   "created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                   ("2" * 32, "legacy-scope", "旧风格", "[]", "draft", "1" * 32,
                    json.dumps({"name": "旧风格"}), "admin", 1, 1))
    current = PlatformStore(tmp_path / "data")
    current.initialize()
    current.initialize()
    with current.read() as db:
        source = db.execute("SELECT * FROM style_sources").fetchone()
        template = db.execute("SELECT * FROM style_templates").fetchone()
        assert source["style_brand_id"] == template["style_brand_id"] == "default"
        assert source["prompt_text"] == "柔光" and template["source_id"] == source["id"]
        assert db.execute("SELECT name FROM style_brands WHERE brand_id='legacy-scope' AND id='default'").fetchone()[0] == "默认品牌"
        assert db.execute("SELECT COUNT(*) FROM schema_migrations WHERE version='0007'").fetchone()[0] == 1


def test_multiple_brands_have_independent_styles_and_compatible_references(tmp_path):
    code = '''
from fastapi.testclient import TestClient
import main
from canvas_core.account_storage import account_scope
from canvas_core.platform.style_schema import StyleRef
from tests.platform_style_fixtures import example_analysis

origin='https://platform.test'
def browser(**kwargs):
    return TestClient(main.app,base_url=origin,headers={'Origin':origin,**kwargs})
with browser() as admin:
    setup=main.SETUP_TOKEN.path.read_text().strip()
    assert admin.post('/api/account/register',json={'account':'Admin','password':'pw','setup_token':setup}).status_code==201
    user=browser()
    owner=user.post('/api/account/register',json={'account':'Creator','password':'pw'}).json()['account']['account_id']
    root='/api/admin/platform/styles'
    assert admin.get(root+'/brands').json()['items'][0]['id']=='default'
    assert user.get(root+'/brands').status_code==403
    assert user.post(root+'/brands',json={'name':'无权限'}).status_code==403
    assert user.get('/api/platform/style-brands').json()['items']==[]
    a=admin.post(root+'/brands',json={'name':' Atelier A ','description':'柔光风格'}).json()['brand']
    b=admin.post(root+'/brands',json={'name':'品牌B'}).json()['brand']
    assert a['name']=='Atelier A' and a['id']!=b['id']
    for duplicate in ['atelier a','Ａｔｅｌｉｅｒ　Ａ']:
        assert admin.post(root+'/brands',json={'name':duplicate}).status_code==409
    assert admin.post(root+'/brands',json={'name':'   '}).status_code==422
    assert admin.post(root+'/sources',data={'title':'错误品牌','prompt':'柔光','style_brand_id':'f'*32}).status_code==404
    source=admin.post(root+'/sources',data={'title':'A来源','prompt':'柔光','style_brand_id':a['id']}).json()['source']
    assert source['style_brand_id']==a['id'] and source['brand_name']=='Atelier A'
    created=[]
    for group,name in [(a,'A-1'),(a,'A-2'),(b,'B-1')]:
        payload={'name':name,'style_brand_id':group['id'],'analysis':example_analysis(),
                 'compiled':{'positive':name+'柔和窗光'}}
        if name=='A-1':payload['source_id']=source['id']
        response=admin.post(root+'/templates',json=payload)
        assert response.status_code==201,response.text
        created.append(response.json()['template'])
    one,two,other=created
    assert len(admin.get(root+'/templates',params={'style_brand_id':a['id']}).json()['items'])==2
    assert len(admin.get(root+'/templates',params={'style_brand_id':b['id']}).json()['items'])==1
    assert admin.get(root+'/templates',params={'style_brand_id':'f'*32}).status_code==404
    assert user.get('/api/platform/styles').json()['items']==[]
    for template in [one,other]:
        response=admin.post(root+'/templates/'+template['id']+'/publish',json={})
        assert response.status_code==200,response.text
    brands=user.get('/api/platform/style-brands').json()['items']
    assert {item['id'] for item in brands}=={a['id'],b['id']}
    assert all(item['style_count']==1 for item in brands)
    assert len(user.get('/api/platform/styles').json()['items'])==2
    a_items=user.get('/api/platform/styles',params={'style_brand_id':a['id']}).json()['items']
    assert [item['id'] for item in a_items]==[one['id']]
    assert user.get('/api/platform/styles',params={'style_brand_id':b['id'],'q':'A-1'}).json()['items']==[]
    assert user.get('/api/platform/styles',params={'style_brand_id':b['id'],'cursor':one['id']}).status_code==400
    # 旧客户端不带品牌字段保存时保留当前归属，不回落默认品牌。
    draft=admin.get(root+'/templates/'+one['id']).json()['template']['draft']
    draft.pop('style_brand_id')
    assert admin.put(root+'/templates/'+one['id'],json=draft).json()['template']['style_brand_id']==a['id']
    draft['style_brand_id']=b['id']
    assert admin.put(root+'/templates/'+one['id'],json=draft).status_code==400
    assert admin.post(root+'/templates',json=draft).status_code==400
    assert admin.post(root+'/sources/'+source['id']+'/analyze',json={'template_id':other['id']}).status_code==400
    assert admin.get('/api/admin/platform/overview').json()['queued_jobs']==0
    assert admin.put(root+'/brands/'+a['id'],json={'name':'新品牌名称','description':'更新说明'}).status_code==200
    public=user.get('/api/platform/styles/'+one['id']).json()['style']
    assert public['brand_name']=='新品牌名称' and public['style_brand_id']==a['id']
    assert public['version']==1
    assert admin.put(root+'/brands/'+b['id'],json={'name':'新品牌名称'}).status_code==409
    with account_scope(owner):
        applied=main.PLATFORM.styles.apply(StyleRef(template_id=one['id'],version=1),'玻璃杯','','Gemini',[])
        assert 'A-1柔和窗光' in applied['prompt']
    # 新旧来源的默认参数与媒体实例范围保持兼容。
    legacy=admin.post(root+'/sources',data={'title':'未指定品牌','prompt':'胶片'}).json()['source']
    assert legacy['style_brand_id']=='default'
    token=admin.post('/api/admin/platform/agent/tokens',json={'name':'品牌工具','scopes':['styles:read','styles:write']}).json()['token']
    agent=browser(Authorization='Bearer '+token)
    agent_root='/api/agent/v1/styles'
    added=agent.post(agent_root+'/brands',json={'name':'智能体品牌'})
    assert added.status_code==200,added.text
    identity=added.json()['data']['id']
    assert any(item['id']==identity for item in agent.get(agent_root+'/brands').json()['data']['items'])
    assert agent.patch(agent_root+'/brands/'+identity,json={'name':'智能体品牌更新'}).status_code==200
    assert agent.get(agent_root,params={'style_brand_id':a['id']}).json()['data']['items'][0]['style_brand_id']==a['id']
    assert user.get('/api/platform/styles',params={'style_brand_id':identity}).json()['items']==[]
'''
    environment = {key: value for key, value in os.environ.items()
                   if not key.startswith(("CANVAS_", "API_PROVIDER_"))}
    environment.update(CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
                       CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result = subprocess.run([sys.executable, "-X", "utf8", "-c", code], cwd=ROOT, env=environment,
                            capture_output=True, encoding="utf-8", timeout=90)
    assert result.returncode == 0, result.stdout + result.stderr
