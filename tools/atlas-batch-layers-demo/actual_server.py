"""当前真实 Atlas 页面 + 隔离演示扩展。正式静态源码原样读取，用户数据独立。"""
from pathlib import Path
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import HTMLResponse, FileResponse, Response
from fastapi.staticfiles import StaticFiles
import argparse
import sys
import json
import re
from local_generator import generate_image, DemoFailure

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from canvas_core.atlas import ai_provider
from canvas_core.atlas.shiyin_bridge import create_router

DATA = ROOT / '.codex-artifacts/atlas-batch-layers-demo/actual-data'
DATA.mkdir(parents=True, exist_ok=True)
app = FastAPI(title='当前真实 Atlas 页面 · 分组图层隔离演示')
jobs = []
provider = {'id':'demo','name':'本地演示（不调用 AI）','image_models':['gemini-3-pro-image-preview'],'enabled':True}


@app.get('/api/atlas/jobs')
def demo_jobs():
    return jobs


@app.post('/api/demo/jobs')
async def publish_jobs(request: Request):
    global jobs
    jobs = await request.json()
    return {'ok': True}


@app.post('/api/demo/generate')
def demo_generate(data: dict):
    # FastAPI 在线程池中执行同步出口，使多组请求真实并发。
    try:
        return generate_image(data)
    except DemoFailure as error:
        return Response(json.dumps({'error':str(error)},ensure_ascii=False),status_code=503,media_type='application/json')
    except (ValueError, KeyError, OSError) as error:
        return Response(json.dumps({'error':str(error)},ensure_ascii=False),status_code=400,media_type='application/json')


@app.api_route('/api/personal-preferences', methods=['GET','PUT'])
async def preferences(request: Request):
    if request.method == 'PUT':
        preferences.value = await request.json()
    return preferences.value


preferences.value = {}
app.include_router(create_router(data_root=lambda:DATA, provider=lambda pid:provider if pid=='demo' else {},
    provider_key=lambda pid:'local-demo-only' if pid=='demo' else '',providers=lambda:[provider],image_protocol=lambda p,m:'gemini'))


def blocked(*args, **kwargs):
    raise ai_provider.ProviderError('当前是界面演示，不调用真实 AI；请使用顶部“立即生成”验证六框分组，或导入真实结果')


# 替换所有可能的模型出口，避免当前真实页面中的旧入口误触外部服务。
ai_provider.configure_runtime(generate=blocked, analyze=blocked, credential=lambda:'')


@app.get('/')
def index():
    source = (ROOT / 'static/atlas/index.html').read_text(encoding='utf-8')
    # 正式接入后仍保留隔离演示入口，避免同时加载两套工作区扩展。
    source = re.sub(r'<link rel="stylesheet" href="(?:workspace|sidebar|versions|library-motion)\.css[^\"]*">', '', source)
    source = re.sub(r'<script src="(?:layers|versions|workspace|library-motion)\.js[^\"]*"></script>', '', source)
    source = source.replace('</head>', '<link rel="stylesheet" href="/demo/actual.css"><link rel="stylesheet" href="/demo/sidebar.css"><link rel="stylesheet" href="/demo/versions.css"><link rel="stylesheet" href="/demo/library-motion.css"></head>')
    source = source.replace('</body>', '<script src="/demo/core.js"></script><script src="/demo/versions.js"></script><script src="/demo/actual.js"></script><script src="/demo/library-motion.js"></script></body>')
    return HTMLResponse(source, headers={'Cache-Control':'no-store'})


@app.get('/reference.jpg')
def reference():
    return FileResponse(ROOT/'atlas-reconstruct-vision/atlas-architecture-package/reference.jpg')


app.mount('/demo', StaticFiles(directory=HERE), name='demo')
app.mount('/static', StaticFiles(directory=ROOT/'static'), name='static')
app.mount('/', StaticFiles(directory=ROOT/'static/atlas'), name='actual-atlas')

if __name__ == '__main__':
    import uvicorn
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,default=8948)
    args=parser.parse_args()
    print(f'当前真实 Atlas 页面演示：http://127.0.0.1:{args.port}/',flush=True)
    uvicorn.run(app,host='127.0.0.1',port=args.port,access_log=False)
