"""正式 Atlas 源码集成验收服务；模型替身只存在于本测试进程。"""
import argparse
import os
import sys
import time
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageChops
from canvas_core.atlas import ai_provider, edit_jobs as jobs
from canvas_core.atlas.shiyin_bridge import create_router

app=FastAPI(title='Atlas 正式代码集成验收（测试模型）')
DATA=Path(os.environ.get('ATLAS_TEST_DATA_ROOT',ROOT/'.codex-artifacts/atlas-batch-layers-formal/data'))
DATA.mkdir(parents=True,exist_ok=True)
provider={'id':'test-provider','name':'集成测试模型（不计费）','image_models':['test-image-model'],'enabled':True}
import json
providers=json.loads(os.environ['ATLAS_TEST_PROVIDERS']) if os.environ.get('ATLAS_TEST_PROVIDERS') else [provider]
def readiness(p):
    reason='平台已禁用' if p.get('enabled') is False else '未配置 API Key' if p.get('test_unconfigured') else ''
    return {'ready':not reason,'reason':reason}
app.include_router(create_router(data_root=lambda:DATA,provider=lambda pid:next((p for p in providers if p['id']==pid),{}),
    provider_key=lambda pid:'test-only' if any(p['id']==pid for p in providers) else '',providers=lambda:providers,
    image_protocol=lambda p,m:p.get('protocol','gemini'),image_readiness=readiness))


def generate(prompt,images,aspect,output,settings):
    time.sleep(float(os.environ.get('ATLAS_TEST_GENERATION_DELAY', '.4')))
    output.mkdir(parents=True,exist_ok=True)
    source=Image.open(images[0]).convert('RGB')
    allowed=output.parent/'allowed.png'
    if allowed.exists():
        job=jobs.read(output.parents[1]/'submission.json');group=next(g for g in job['groups'] if g['group_id']==output.parent.name)
        x,y,w,h=group['context'];mask=Image.open(allowed).crop((x,y,x+w,y+h)).convert('L')
        guide=Image.new('L',source.size,0);guide.paste(mask,tuple(group['transform']['offset']))
    else:
        guide=Image.open(images[1]).convert('L')
    result=Image.composite(ImageChops.blend(source,Image.new('RGB',source.size,'#385b8b'),.5),source,guide)
    result.save(output/'generated.png');return output/'generated.png'


ai_provider.configure_runtime(generate=generate,analyze=lambda *a,**kw:{})
preferences={}
@app.api_route('/api/personal-preferences',methods=['GET','PUT'])
async def prefs(request:Request):
    if request.method=='PUT':preferences.update(await request.json())
    return preferences
@app.get('/reference.jpg')
def reference():return FileResponse(ROOT/'atlas-reconstruct-vision/atlas-architecture-package/reference.jpg')
app.mount('/static',StaticFiles(directory=Path(os.environ.get('ATLAS_TEST_STATIC_ROOT',ROOT/'static'))),name='shared-static')
app.mount('/',StaticFiles(directory=Path(os.environ.get('ATLAS_TEST_WEB_ROOT',ROOT/'static/atlas')),html=True),name='formal-atlas')

if __name__=='__main__':
    import uvicorn
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--port',type=int,default=8950);args=parser.parse_args()
    uvicorn.run(app,host='127.0.0.1',port=args.port,access_log=False)
