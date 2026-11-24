import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException

from tools.platform.material_gateway import redeem


def test_gateway_ticket_is_scoped_and_single_use(tmp_path, monkeypatch):
    gateway = "https://inference.example/generate"
    cipher_key = Fernet.generate_key()
    monkeypatch.setenv("MATERIAL_GATEWAY_URL", gateway)
    monkeypatch.setenv("MATERIAL_TICKET_KEY", cipher_key.decode())
    monkeypatch.setenv("MATERIAL_REPLAY_DB", str(tmp_path / "replays.db"))
    def issue(endpoint):
        return Fernet(cipher_key).encrypt(json.dumps({"id":"run","endpoint":endpoint,"body":{"model":"image"}}).encode()).decode()
    with pytest.raises(HTTPException) as other_endpoint:
        redeem(issue("https://other.example/generate"))
    assert other_endpoint.value.status_code == 403
    token = issue(gateway)
    assert redeem(token)["body"]["model"] == "image"
    with pytest.raises(HTTPException) as replay:
        redeem(token)
    assert replay.value.status_code == 409


def test_gateway_sends_bound_provider_request(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    import httpx
    from tools.platform import material_gateway as gateway

    endpoint = "https://node.example/generate"
    key = Fernet.generate_key()
    monkeypatch.setenv("MATERIAL_GATEWAY_URL", endpoint)
    monkeypatch.setenv("MATERIAL_TICKET_KEY", key.decode())
    monkeypatch.setenv("MATERIAL_REPLAY_DB", str(tmp_path/"replay.db"))
    observed = []
    def upstream(request):
        observed.append((request.url.path,request.headers["authorization"]))
        return httpx.Response(200,json={"data":[{"b64_json":"aW1n"}]})
    client = httpx.AsyncClient
    monkeypatch.setattr(gateway.httpx, "AsyncClient", lambda **kwargs:client(transport=httpx.MockTransport(upstream), **kwargs))
    claim = {"id":"example", "endpoint":endpoint, "body":{"n":1,"model":"m","prompt":"subject"},
             "upstream":{"generation":"https://provider.example/v1/images/generations","edit":"https://provider.example/v1/images/edits",
                         "authorization":"Bearer test-fixture"}}
    ticket = Fernet(key).encrypt(json.dumps(claim).encode()).decode()
    with TestClient(gateway.app) as browser:
        reply = browser.post("/generate",data={"ticket":ticket},files={"images":("ref.png",b"demo","image/png")})
        assert reply.status_code==200,reply.text
        assert reply.json()["data"][0]["b64_json"]=="aW1n"
    assert observed==[("/v1/images/edits","Bearer test-fixture")]


def test_direct_plans_return_to_owner_and_review_queue(tmp_path):
    script = r'''
import hashlib, json, os, time
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from PIL import Image
import main
from tests.platform_style_fixtures import example_analysis
site = 'https://platform.test'
def client():
    return TestClient(main.app,base_url=site,headers={'Origin':site})
with client() as admin:
    token=(main.ACCOUNT_STORE.system_root/'setup-token.txt').read_text().strip()
    assert admin.post('/api/account/register',json={'account':'Admin','password':'pw','setup_token':token}).status_code==201
    user,other=client(),client()
    for c,name in ((user,'Maker'),(other,'Viewer')):
        assert c.post('/api/account/register',json={'account':name,'password':'pw'}).status_code==201
    settings='/api/admin/platform/material-settings'
    config={'resources':[{'name':'test','model':'demo','endpoint':'https://model.test/v1'}]}
    assert user.put(settings,json=config).status_code==403
    assert admin.put(settings,json=config).status_code==200
    base='/api/platform/material-runs'
    cat=user.get('/api/platform/material-studio').json()['categories'][0]['id']
    assert user.post(base,json={'resource':'other','prompt':'one','category_id':cat}).status_code==400
    issued=user.post(base,json={'resource':'test','prompt':'one','category_id':cat})
    assert issued.status_code==201,issued.text
    plan=issued.json()
    assert plan['endpoint']=='https://model.test/v1'
    secret='test-only-provider-secret'
    key=Fernet.generate_key()
    os.environ['MATERIAL_TICKET_KEY']=key.decode()
    saved=admin.put('/api/providers/cards/team-image',json={'id':'team-image','name':'team','protocol':'openai',
        'base_url':'https://provider.invalid/v1','api_key':secret,'image_models':['demo'],'user_visible_models':['demo']})
    assert saved.status_code==200,saved.text
    protected={'name':'signed','model':'demo','provider_id':'team-image','endpoint':'https://node.test/generate','mode':'ticket'}
    assert admin.put(settings,json={'resources':[protected]}).status_code==200
    signed=user.post(base,json={'resource':'signed','prompt':'two','category_id':cat})
    assert signed.status_code==201 and secret not in signed.text,signed.text
    claim=json.loads(Fernet(key).decrypt(signed.json()['body']['ticket'].encode(),ttl=300))
    assert claim['upstream']['authorization']=='Bearer '+secret
    assert claim['upstream']['generation']=='https://provider.invalid/v1/images/generations'
    assert admin.put(settings,json=config).status_code==200
    dst=base+'/'+plan['id']+'/result'
    pic=BytesIO();Image.new('RGB',(32,32),'gray').save(pic,'PNG')
    def upload(c):
        return c.post(dst,files={'file':('image.png',pic.getvalue(),'image/png')})
    assert upload(other).status_code==404
    assert user.post(dst,files={'file':('x','invalid','image/png')}).status_code==415
    with ThreadPoolExecutor(2) as pool:
        uploads=list(pool.map(upload,[user,user]))
    assert all(r.status_code==200 for r in uploads),[r.text for r in uploads]
    item=uploads[0].json()
    assert item==uploads[1].json()
    fetched=user.get(item['url'])
    assert fetched.status_code==200,(fetched.status_code,fetched.text[:100] if fetched.is_error else '')
    assert Image.open(BytesIO(fetched.content)).convert('RGB').getpixel((0,0))==(128,128,128)
    original=user.get('/platform-media/'+hashlib.sha256(pic.getvalue()).hexdigest()+'.png')
    assert original.content==pic.getvalue()
    assert other.get(base).json()['items']==[]
    assert user.get(base).json()['items'][0]['review_status']=='pending'
    decision=admin.post('/api/admin/platform/assets/review',json={'ids':[item['review_id']],'action':'approve','note':'通过'})
    assert decision.status_code==200,decision.text
    assert user.get(base).json()['items'][0]['review_note']=='通过'
    assert user.get('/api/admin/platform/material-runs').status_code==403
    monitored=admin.get('/api/admin/platform/material-runs').json()['items']
    assert any(r['id']==plan['id'] and r['owner']=='Maker' and r['review_status']=='approved' for r in monitored)
    with main.PLATFORM.store.read() as db:
        assert db.execute("SELECT status FROM usage_events WHERE ref=?", (plan['id'],)).fetchone()[0]=='succeeded'
    brand=admin.post('/api/admin/platform/styles/brands',json={'name':'A','tone':'克制','story':'起源','copy_rules':'短句','visual_direction':'暖色'}).json()['brand']
    assert admin.put('/api/admin/platform/styles/brands/'+brand['id'],json={'name':'B'}).json()['brand']['copy_rules']=='短句'
    root='/api/admin/platform/styles'
    source=admin.post(root+'/sources',data={'title':'风格','style_brand_id':brand['id'],'prompt':'暖色'},
        files={'files':('ref.png',pic.getvalue(),'image/png')}).json()['source']
    draft={'name':'产品照','category':'主图','style_brand_id':brand['id'],'source_id':source['id'],'analysis':example_analysis(),
        'compiled':{'positive':'自然暖色'},'disclose_prompt':True}
    template=admin.post(root+'/templates',json=draft).json()['template']
    main.PLATFORM.analysis.resolve=lambda media,model:{'model':'fixture','provider':{'id':'test'}}
    async def analysis(transport,system,user,media):
        assert '文案规则：短句' in user and len(media)==2
        return json.dumps(example_analysis(),ensure_ascii=False)
    main.PLATFORM.analysis.call=analysis
    extra=BytesIO();Image.new('RGB',(32,32),'blue').save(extra,'PNG')
    appended=admin.post(root+'/templates/'+template['id']+'/samples',files={'files':('extra.png',extra.getvalue(),'image/png')})
    assert appended.status_code==202,appended.text
    for _ in range(120):
        job=admin.get('/api/platform/jobs/'+appended.json()['job_id']).json()['job']
        if job['status'] in ('succeeded','failed'):break
        time.sleep(.1)
    assert job['status']=='succeeded',job
    current=admin.get(root+'/templates/'+template['id']).json()['template']['draft']
    assert len(current['compiled']['reference_images'])==2 and current['disclose_prompt'] and current['category']=='主图'
'''
    env = {k:v for k,v in os.environ.items() if not k.startswith(("CANVAS_", "API_PROVIDER_"))}
    env.update(CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
               CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result = subprocess.run([sys.executable, "-X", "utf8", "-c", script], env=env,
                            cwd=Path(__file__).resolve().parents[1], capture_output=True, encoding="utf-8", timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr
