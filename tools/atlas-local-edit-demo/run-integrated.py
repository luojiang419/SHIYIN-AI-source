"""隔离运行正式 Atlas 前端和局部编辑接口；真实模型由已登录的客户端代理。"""
import argparse
import base64
import http.cookiejar
import json
import math
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from canvas_core.atlas import ai_provider
from canvas_core.atlas.shiyin_bridge import create_router

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port',type=int,default=8946)
args=parser.parse_args()
DATA=ROOT/'.codex-artifacts/atlas-local-edit-demo/integrated-data'
DATA.mkdir(parents=True,exist_ok=True)
client=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
client.open('http://127.0.0.1:3000/api/auth/bootstrap',timeout=15).read()


def installed(path,payload=None,timeout=30):
    request=urllib.request.Request('http://127.0.0.1:3000'+path,
        json.dumps(payload).encode() if payload is not None else None,{'Content-Type':'application/json'})
    return json.loads(client.open(request,timeout=timeout).read())


cap=installed('/api/atlas/capabilities')
options=cap.get('generation_options') or []
providers=[{'id':p['id'],'name':p['name'],'image_models':p['models'],'enabled':True} for p in options]
app=FastAPI(title='Atlas 正式局部编辑集成验收')
app.include_router(create_router(data_root=lambda:DATA,provider=lambda pid:next((p for p in providers if p['id']==pid),{}),
    provider_key=lambda pid:'local-installed-provider' if any(p['id']==pid and p['configured'] for p in options) else '',
    providers=lambda:providers,image_protocol=lambda p,m:'gemini'))


def generate(prompt,images,aspect,output,settings):
    a,b=map(int,aspect.split(':'));scale=math.ceil((4096 if settings.get('resolution')=='4K' else 2048)/max(a,b))
    payload={'prompt':prompt,'provider_id':settings['provider_id'],'model':settings['model'],
        'size':f'{a*scale}x{b*scale}','n':1,'auto_optimize_prompt':False,'reference_images':[
            {'url':'data:image/png;base64,'+base64.b64encode(p.read_bytes()).decode(),
             'kind':'image','mime':'image/png','name':p.name,'asset_index':i+1} for i,p in enumerate(images)]}
    output.mkdir(parents=True,exist_ok=True)
    # 提交前留存不可重复提交标记；请求未知时没有重试循环。
    record={'status':'submitting','references':[str(p) for p in images],'settings':settings,'aspect':aspect,'time':time.time()}
    (output/'proxy-request.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf8')
    try:
        task=installed('/api/canvas-image-tasks',payload)
        record.update(task)
        (output/'proxy-request.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf8')
        for _ in range(400):
            result=installed('/api/canvas-image-tasks/'+task['task_id'])
            if result['status']=='succeeded':
                generated=result['result']
                if generated['provider_id']!=settings['provider_id'] or generated['model']!=settings['model']:
                    raise ai_provider.ProviderError('实际平台或模型不匹配，未采用结果')
                url=generated['images'][0]
                raw=client.open('http://127.0.0.1:3000'+url,timeout=30).read()
                target=output/'generated-image.bin';target.write_bytes(raw)
                record.update(status='succeeded',generation_elapsed_seconds=generated.get('generation_elapsed_seconds'))
                (output/'proxy-request.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf8')
                return target
            if result['status'] not in ('queued','running'):
                raise ai_provider.ProviderError(result.get('error') or '生成状态未知',uncertain=True)
            time.sleep(1)
        raise ai_provider.ProviderError('生成超时，请核对任务记录',uncertain=True)
    except (urllib.error.URLError,TimeoutError):
        raise ai_provider.ProviderError('客户端连接中断，未自动重试，请核对任务记录',uncertain=True) from None


def analyze(image,prompt,additional,*,response_schema=None):
    if response_schema is not None:
        prompt+='\nRequired JSON schema: '+json.dumps(response_schema)
    config=installed('/api/runtime/config')
    pid=config['default_provider_ids']['chat']
    option=next(p for p in config['api_providers'] if p['id']==pid)
    result=installed('/api/canvas-llm',{'provider':pid,'model':option['chat_models'][0],
        'message':prompt,'retry_524':0,'images':['data:image/png;base64,'+base64.b64encode(p.read_bytes()).decode() for p in [image,*additional]]},timeout=180)
    text=result['text'].strip().removeprefix('```json').removesuffix('```').strip()
    # 只记录非敏感定位结果和实际模型；凭据始终留在已登录客户端。
    (image.parent/'vision-evidence.json').write_text(json.dumps({'model':result['model'],'timing':result.get('timing'),'text':text},ensure_ascii=False,indent=2),encoding='utf8')
    return json.loads(text)


ai_provider.configure_runtime(generate=generate,analyze=analyze)


@app.get('/api/personal-preferences')
def preferences():
    return installed('/api/personal-preferences')


@app.get('/')
def index():
    return FileResponse(ROOT/'static/atlas/index.html')


app.mount('/static',StaticFiles(directory=ROOT/'static'),name='static')
# index 相对资源；不映射用户数据目录，只提供正式 Atlas 的静态文件。
app.mount('/',StaticFiles(directory=ROOT/'static/atlas'),name='atlas')

if __name__=='__main__':
    import uvicorn
    uvicorn.run(app,host='127.0.0.1',port=args.port,access_log=False)
