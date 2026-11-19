import os
import subprocess
import sys
from pathlib import Path


def test_assessment_cache_quota_and_private_snapshot(tmp_path):
    code = '''
import json
import os
import time
from io import BytesIO
from pathlib import Path
from fastapi.testclient import TestClient
from PIL import Image
import main
from canvas_core.account_storage import account_scope
from canvas_core.platform.scoring import ScoringSpec
from tests.test_platform_scoring import features

origin='https://platform.test'
def client():
    return TestClient(main.app,base_url=origin,headers={'Origin':origin})
def wait(client,identifier):
    for _ in range(80):
        data=client.get('/api/platform/jobs/'+identifier).json()['job']
        if data['status'] in {'failed','succeeded','cancelled'}:return data
        time.sleep(.075)
    raise AssertionError('任务超时')
def resolve(has_images,model):
    return {'provider':{'id':'mock'},'model':'mock','protocol':'chat_completions'}
calls=[]
async def call(transport,prompt,context,images):
    calls.append(len(images))
    if '相对修正' in prompt:
        return json.dumps({'correction':1,'rationale':'主体边缘清楚','improvements':[
            {'dimension_id':'composition','change':'留白','expected_impact':'突出商品'}]},ensure_ascii=False)
    return features(ScoringSpec(),4,'暖灰').model_dump_json()
main.PLATFORM.analysis.resolve=resolve
main.PLATFORM.analysis.call=call
with client() as admin:
    token=main.SETUP_TOKEN.path.read_text().strip()
    register='/api/account/register'
    assert admin.post(register,json={'account':'Admin','password':'pw','setup_token':token}).status_code==201
    creator,visitor=client(),client()
    owner=creator.post(register,json={'account':'A','password':'pw'}).json()['account']['account_id']
    visitor.post(register,json={'account':'B','password':'pw'})
    category=creator.get('/api/platform/assessment-context/defaults').json()['category'][0]
    route='/api/admin/platform/viral'
    for label,color in [('hit','green'),('poor','orange')]:
        image=BytesIO();Image.new('RGB',(17,15),color).save(image,'PNG')
        case=admin.post(route+'/cases',files=[('files',(label+'.png',image.getvalue(),'image/png'))],
                        data={'payload_json':json.dumps({'title':label,'category':category,'channel':'淘宝',
                                                          'label':label,'metrics':{'sales':5}})})
        assert case.status_code==201,case.text
        job=admin.post(route+'/cases/reanalyze',json={'ids':[case.json()['case']['id']]}).json()['job_ids'][0]
        assert wait(admin,job)['status']=='succeeded'
    assert visitor.get(route+'/cases').status_code==403
    with account_scope(owner):
        source=Path(os.fspath(main.OUTPUT_OUTPUT_DIR))/'demo.png'
        Image.new('RGB',(20,17),'yellow').save(source)
        url=main.media_url_from_path(str(source))
    api='/api/platform/assessments'
    body={'media_url':url,'context':{'category':category,'channel':'淘宝'}}
    created=creator.post(api,json=body)
    assert created.status_code==202,created.text
    results=created.json()
    assert wait(creator,results['job_id'])['status']=='succeeded'
    identity=results['assessment_id']
    report=creator.get(api+'/'+identity).json()['report']
    assert report['overall']>60 and report['confidence']=='low'
    assert len(report['suggestions'])==1 and calls[-1]==3
    assert 'llm_meta' not in report
    assert visitor.get(api+'/'+identity).status_code==404
    assert visitor.get(report['media_url']).status_code==404
    assert admin.get(route+'/assessments/'+identity).json()['report']['llm_meta']['compare_model']=='mock'
    assert creator.post(api,json=body).json()['assessment_id']==identity
    assert admin.put('/api/admin/accounts/'+owner,json={'quota':{'assessment_daily':1}}).status_code==200
    assert creator.post(api,json={**body,'force':True}).status_code==429
    assert admin.put('/api/admin/accounts/'+owner,json={'quota':{'assessment_daily':2}}).status_code==200
    forced=creator.post(api,json={**body,'force':True}).json()
    assert forced['assessment_id']!=identity and wait(creator,forced['job_id'])['status']=='succeeded'
    assert len(calls)==6,calls
    source.unlink()
    assert creator.get(api+'/'+identity).status_code==200
    assert creator.get(report['media_url']).status_code==200
'''
    env = {key: value for key, value in os.environ.items() if not key.startswith(("CANVAS_", "API_PROVIDER_"))}
    env.update(CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
               CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result = subprocess.run([sys.executable, "-X", "utf8", "-c", code], env=env,
                            cwd=Path(__file__).resolve().parents[1], capture_output=True, encoding="utf8", timeout=90)
    assert result.returncode == 0, result.stdout + result.stderr
