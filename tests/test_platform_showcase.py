import os
import subprocess
import sys
from pathlib import Path


def test_showcase_redacts_private_groups_and_preserves_published_media(tmp_path):
    code = '''
import json
import time
from io import BytesIO
from PIL import Image
from fastapi.testclient import TestClient
import main
from canvas_core.image_generation_metadata import embed
from canvas_core.accounts import now_ms

origin='https://platform.test'
def client():
    return TestClient(main.app,base_url=origin,headers={'Origin':origin})
def wait(client,job_id):
    for _ in range(100):
        job=client.get('/api/platform/jobs/'+job_id).json()['job']
        if job['status'] in {'succeeded','failed'}:return job
        time.sleep(.08)
    raise AssertionError('回填任务超时')
with client() as admin:
    token=main.SETUP_TOKEN.path.read_text().strip()
    register='/api/account/register'
    admin.post(register,json={'account':'Admin','password':'pw','setup_token':token})
    author,viewer=client(),client()
    owner=author.post(register,json={'account':'Artist','password':'pw'}).json()['account']['account_id']
    author.put('/api/account/profile',json={'display_name':'设计师甲'})
    viewer.post(register,json={'account':'Viewer','password':'pw'})
    category=viewer.get('/api/platform/assessment-context/defaults').json()['category'][0]
    original=main.ACCOUNT_STORE.account_layout(owner).media_generated/'sample.png'
    Image.new('RGB',(21,19),'green').save(original)
    embed(original,{'schema':'shiyin.generation/1','original_prompt':'原始专属提示词',
                    'run':{'prompt':'完整有效提示词','refs':[]},'parameters':{'model':'mock','size':'1024x1024'}})
    with original.open('rb') as handle:
        blob=main.PLATFORM.media.store_image(handle)
    with main.PLATFORM.store.write() as db:
        db.execute(
            "INSERT INTO assessments(id,account_id,work_id,media_sha,media_ext,cache_key,context_json,model_id,model_version,"
            "trigger,status,overall,grade,confidence,dimensions_json,created_at) "
            "VALUES('chosen',?,'work',?,?,'demo',?,'default',1,'manual','succeeded',90,'S','medium',?,?)",
            (owner,blob.sha,blob.ext,json.dumps({'category':category,'channel':'淘宝'}),json.dumps({
             'composition':{'name':'构图','score':90,'evidence':'主体清楚'}}),now_ms()),
        )
        main.PLATFORM.media.add_reference(db,'assessment:chosen',blob,owner,'private')
    feedback=admin.post('/api/admin/platform/feedback',json={
       'assessment_id':'chosen','sku':'demo','category':category,'channel':'淘宝',
       'period_start':'2026-10-01','period_end':'2026-10-31','metrics':{'sales':17731,'gmv':500000},
       'audience':{'age_share':{'18-24':.67}},'consumer':{'motives':['复购样例']},'label':'hit',
    })
    assert feedback.status_code==202,feedback.text
    feedback=feedback.json()
    assert wait(admin,feedback['job_id'])['status']=='succeeded'
    path='/api/admin/platform/showcase'
    entry={'assessment_id':'chosen','title':'秋季样片','launch_result_id':feedback['id'],'sales_index':92,
           'tags':['服饰'],'visibility':{'audience':False}}
    created=admin.post(path,json=entry)
    assert created.status_code==201,created.text
    identity=created.json()['entry']['id']
    assert viewer.get(path).status_code==403
    public='/api/platform/showcase'
    public_row=viewer.get(public+'/'+identity).json()['entry']
    assert public_row['author']=='设计师甲' and public_row['sales_index']==92
    assert 'audience' not in public_row and 'metrics_absolute' not in public_row
    assert '17731' not in json.dumps(public_row) and '500000' not in json.dumps(public_row)
    assert public_row['generation']['effective_prompt']=='完整有效提示词'
    assert public_row['consumer']['motives']==['复购样例']
    assert public_row['assessment']['grade']=='S'
    assert viewer.get(public+'?category='+category+'&grade=S&q=设计师').json()['items'][0]['id']==identity
    assert admin.put(path+'/'+identity,json={**entry,'show_prompt':False,'visibility':{
        'assessment':False,'audience':False,'metrics_absolute':True,
    }}).status_code==200
    selected=viewer.get(public+'/'+identity).json()['entry']
    assert 'generation' not in selected and 'assessment' not in selected and 'score' not in selected
    assert selected['metrics_absolute']['sales']==17731
    assert viewer.get(public+'?grade=S').json()['items']==[]
    original.unlink()
    assert admin.delete('/api/admin/accounts/'+owner).status_code==200
    selected=viewer.get(public+'/'+identity).json()['entry']
    assert selected['author']=='已注销用户' and viewer.get(blob.url).status_code==200
    assert admin.post(path+'/'+identity+'/hide').status_code==200
    assert viewer.get(public+'/'+identity).status_code==404
    assert viewer.get(blob.url).status_code==404
'''
    env = {key:value for key,value in os.environ.items() if not key.startswith(("CANVAS_","API_PROVIDER_"))}
    env.update(CANVAS_RUNTIME_MODE="server",CANVAS_DATA_DIR=str(tmp_path/"data"),
               CANVAS_DWPOSE_AUTO_DOWNLOAD="0",CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result=subprocess.run([sys.executable,"-X","utf8","-c",code],env=env,cwd=Path(__file__).resolve().parents[1],
                          capture_output=True,encoding="utf8",timeout=90)
    assert result.returncode==0,result.stdout+result.stderr
