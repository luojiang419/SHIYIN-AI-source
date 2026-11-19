import os
import subprocess
import sys
from pathlib import Path

from canvas_core.platform.style_schema import StyleAnalysis
from tests.platform_style_fixtures import example_analysis


def test_versioned_json_schema_matches_validation_model():
    import json

    root = Path(__file__).resolve().parents[1]
    schema = json.loads((root / "canvas_core/platform/schemas/style_analysis.v1.json").read_text(encoding="utf-8"))
    assert schema.pop("$id") == "style_analysis.v1"
    assert schema == StyleAnalysis.model_json_schema()
    assert StyleAnalysis.model_validate(example_analysis()).generation.keywords[0].weight == 1.2


def test_style_analysis_catalog_and_generation_metadata(tmp_path):
    code = '''
import asyncio
import json
import os
import time
import uuid
from io import BytesIO
from pathlib import Path
from PIL import Image
from fastapi.testclient import TestClient
import main
from canvas_core.account_storage import account_scope
from canvas_core.image_generation_metadata import read
from canvas_core.platform.style_schema import StyleRef
from tests.platform_style_fixtures import example_analysis

site='https://platform.test'
def client():
    return TestClient(main.app,base_url=site,headers={'Origin':site})
calls=[]
def resolve(has_images, model_override):
    return {'provider': {'id':'fake'},'model':model_override or 'fake-model','protocol':'chat_completions'}
async def parse(transport, system, user, media):
    calls.append({'user':user,'references':len(media)})
    assert transport['temperature']==0 and 'JSON Schema' in system
    return '{}' if len(calls)==1 else json.dumps(example_analysis(),ensure_ascii=False)
main.PLATFORM.analysis.resolve=resolve
main.PLATFORM.analysis.call=parse

image=BytesIO()
Image.new('RGB',(48,28),(103,80,73)).save(image,'PNG')
files=[('files',('sample.png',image.getvalue(),'image/png'))]
with client() as admin:
    token=main.SETUP_TOKEN.path.read_text().strip()
    register='/api/account/register'
    assert admin.post(register,json={'account':'Admin','password':'pw','setup_token':token}).status_code==201
    user=client()
    owner=user.post(register,json={'account':'Creator','password':'pw'}).json()['account']['account_id']
    root='/api/admin/platform/styles'
    response=admin.post(root+'/sources',files=files,data={'title':'样例窗光','prompt':'布景留白'})
    assert response.status_code==201,response.text
    source=response.json()['source']
    image_ref=source['media'][0]
    image_url=f"/platform-media/{image_ref['sha']}.{image_ref['ext']}"
    assert user.get(image_url).status_code==404
    job=admin.post(root+'/sources/'+source['id']+'/analyze',json={}).json()['job_id']
    for _ in range(100):
        job_data=admin.get('/api/platform/jobs/'+job).json()['job']
        if job_data['status'] in {'failed','succeeded'}:break
        time.sleep(.075)
    assert job_data['status']=='succeeded',job_data
    assert len(calls)==2 and '上一次输出未通过校验' in calls[1]['user']
    template_id=job_data['result']['template_id']
    assert user.get(root+'/templates').status_code==403
    assert user.get('/api/platform/styles').json()['items']==[]
    target=root+'/templates/'+template_id
    draft=admin.get(target).json()['template']['draft']
    draft['category']='静物'
    draft['compiled']['positive']='第一版暖灰布景与柔和窗光'
    assert admin.put(target,json=draft).status_code==200
    assert admin.post(target+'/publish',json={'change_note':'首版'}).json()['style']['version']==1
    assert user.get(image_url).status_code==200
    item=user.get('/api/platform/styles/'+template_id).json()['style']
    assert 'compiled' not in item and 'positive_core' not in item['analysis']['generation']
    assert user.get('/api/platform/styles?category=静物&q=窗光').json()['items'][0]['id']==template_id
    ref=StyleRef(template_id=template_id,version=1,strength='strong')
    preview=user.post('/api/platform/styles/preview-apply',json={'style':ref.model_dump(),'prompt':'玻璃杯'}).json()
    assert preview['prompt']=='玻璃杯' and preview['negative']==''

    draft['compiled']['positive']='第二版布光'
    assert admin.put(target,json=draft).status_code==200
    assert admin.post(target+'/publish',json={}).json()['style']['version']==2
    with account_scope(owner):
        strong=main.PLATFORM.styles.apply(ref,'玻璃杯','universal','Gemini',[])
        assert '第一版' in strong['prompt'] and strong['refs'][0]['url']==image_url
        assert '第二版' not in strong['prompt']
        weak=main.PLATFORM.styles.apply(ref.model_copy(update={'strength':'light'}),'玻璃杯','universal','Gemini',[])
        assert '柔光' in weak['prompt'] and weak['refs']==[]
        strict=main.PLATFORM.styles.apply(ref,'服装保真','try_on','sdxl',[{'url':'/assets/input/author.png'}])
        assert strict['notes'] and len(strict['refs'])==1
        tags=main.PLATFORM.styles.apply(ref,'玻璃杯','universal','sdxl',[{'url':'existing'}])
        assert '(window light:1.2)' in tags['prompt'] and len(tags['refs'])==1 and tags['notes']

    async def configure(payload):
        return {'provider_id':'fake','model':'fake-model','provider':{'id':'fake'}},{}
    async def synthesize(**values):
        assert '第一版' in values['prompt']
        assert any(item['url']==image_url for item in values['references'])
        file=Path(os.fspath(main.OUTPUT_OUTPUT_DIR))/('style-'+uuid.uuid4().hex+'.png')
        Image.new('RGB',(10,10),(130,111,100)).save(file)
        url=main.media_url_from_path(str(file))
        return {'provider':{'id':'fake','name':'样例模型'},'model':'fake-model','references':values['references'],
                'count':1,'raw':{},'images':[url],'image_items':[{'url':url,'width':10,'height':10}],
                'generation_started_at':time.time(),'generation_completed_at':time.time(),'generation_elapsed_seconds':.01}
    main.prepare_online_image_workflow=configure
    main.execute_ai_image_batch=synthesize
    response=user.post('/api/online-image',json={'prompt':'玻璃杯','auto_optimize_prompt':False,'style':ref.model_dump()})
    assert response.status_code==200,response.text
    result=response.json()
    assert result['params']['style_ref']['version']==1
    with account_scope(owner):
        row=main.DATABASE.list_work_items(limit=10)['items'][0]
        assert row['style_ref']['template_id']==template_id and row['style_ref']['version']==1
        metadata=read(main.output_file_from_url(result['images'][0]))
        assert metadata['parameters']['style_ref']['version']==1
        with main.PLATFORM.store.read() as db:
            assert db.execute('SELECT version,surface FROM style_usage WHERE account_id=?',(owner,)).fetchone()['version']==1
    assert admin.post(target+'/archive').status_code==200
    assert user.get('/api/platform/styles').json()['items']==[]
    with account_scope(owner):
        assert main.PLATFORM.styles.apply(ref,'示例','universal','Gemini',[],permit_archived=True)['style_ref']['version']==1
'''
    environment = {key: value for key, value in os.environ.items() if not key.startswith(("CANVAS_", "API_PROVIDER_"))}
    environment.update(CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
                       CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result = subprocess.run([sys.executable, "-X", "utf8", "-c", code], env=environment,
                            cwd=Path(__file__).resolve().parents[1], capture_output=True, encoding="utf8", timeout=90)
    assert result.returncode == 0, result.stdout + result.stderr
