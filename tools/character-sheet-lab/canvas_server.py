"""正式画布角色节点的隔离验证服务；--live 才允许调用安装版已配置的 API。"""
from __future__ import annotations

import argparse
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import time

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, default=8973)
parser.add_argument('--web-root', type=Path, default=ROOT / 'static')
parser.add_argument('--artifacts', type=Path, required=True)
parser.add_argument('--sample-file', type=Path, required=True)
parser.add_argument('--live', action='store_true')
parser.add_argument('--live-limit', type=int, default=2)
args = parser.parse_args()
OUT = args.artifacts.resolve()
OUT.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location('character_sheet_demo_backend', HERE / 'server.py')
lab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lab)
lab.RUNTIME = ROOT / '.codex-tmp/character-sheet-canvas-runtime'
product = lab.engine()
PROVIDER = product.get_api_provider('shiying')
projects = {}
submitted = []
settings = {}
sample_url = ''
app = FastAPI(title='角色设定节点隔离验证', docs_url=None, redoc_url=None)


def write(name, value):
    (OUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


@app.on_event('startup')
async def startup():
    global sample_url
    try:
        sample_url = await product.save_ai_image_to_output(
            {'type': 'b64', 'value': base64.b64encode(args.sample_file.read_bytes()).decode(), 'mime_type': 'image/png'}, prefix='character_reference_')
    except Exception as exc:
        print('验证服务启动失败：' + lab.safe_error(exc), flush=True)
        raise
    saved = OUT / 'projects.json'
    if saved.exists():
        projects.update(json.loads(saved.read_text(encoding='utf-8')))
    previous = OUT / 'submitted.json'
    if previous.exists():
        submitted.extend(json.loads(previous.read_text(encoding='utf-8')))


def project(identifier):
    return {'id': identifier, 'title': '角色设定设计器集成验证', 'kind': 'classic', 'project': 'default',
            'updated_at': time.time(), 'viewport': {'x': 55, 'y': 90, 'scale': .8}, 'connections': [],
            'nodes': [{'id': 'character-designer', 'type': 'film-character-sheet', 'x': 0, 'y': 0, 'w': 440,
                       'apiProvider': 'shiying', 'model': 'gemini-3-pro-image-preview',
                       'characterSheetReferences': [{'url': sample_url, 'name': '原创角色参考.png'}, None, None, None],
                       'characterSheet': {'views': ['face_front', 'face_left', 'body_front', 'body_left', 'body_back', 'hands', 'feet'],
                                          'style': 'photo', 'useLayout': True, 'resolution': '2k'}, 'generatedOutputs': []}]}


@app.middleware('http')
async def local_only(request: Request, call_next):
    if request.method not in ('GET', 'HEAD'):
        origin = request.headers.get('origin')
        if origin and origin != str(request.base_url).rstrip('/'):
            from fastapi.responses import JSONResponse
            return JSONResponse({'detail': '仅允许本机同源请求'}, status_code=403)
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-store'
    return response


@app.get('/')
def index():
    from fastapi.responses import RedirectResponse
    return RedirectResponse('/static/canvas.html?id=character-sheet-integration')


@app.get('/api/runtime/config')
def config():
    models = PROVIDER.get('image_models', [])
    return {'image_models': models, 'video_models': [], 'chat_models': [], 'api_providers': [
        {'id': 'shiying', 'name': PROVIDER.get('name', 'shiying'), 'enabled': True, 'image_models': models,
         'video_models': [], 'chat_models': [], 'image_generation_ready': True}]}


@app.get('/api/account/me')
def account():
    return {'account': {'id': 'character-sheet-validation', 'is_admin': True}}


@app.get('/api/ecommerce/creative/capabilities')
def creative_capabilities():
    return {'providers': [{'id': 'shiying', 'name': PROVIDER.get('name', 'shiying')}],
            'models': [{'provider_id': 'shiying', 'model': name} for name in PROVIDER.get('image_models', [])],
            'routes': {'standard': {'provider_id': 'shiying', 'model': 'gemini-3-pro-image-preview'}},
            'vision_analysis': {'enabled': False}}


@app.get('/api/canvases/{identifier}')
def get_project(identifier: str):
    return {'canvas': projects.get(identifier) or project(identifier)}


@app.put('/api/canvases/{identifier}')
async def save_project(identifier: str, request: Request):
    payload = await request.json()
    value = payload.get('canvas', payload)
    value.update(id=identifier, updated_at=time.time())
    projects[identifier] = value
    write('projects.json', projects)
    return {'canvas': value}


@app.get('/api/canvases/{identifier}/meta')
def metadata(identifier: str):
    return {'id': identifier, 'updated_at': projects.get(identifier, {}).get('updated_at', 1)}


@app.get('/api/app-settings')
def app_settings():
    return settings


@app.put('/api/app-settings')
async def save_settings(request: Request):
    settings.update(await request.json())
    return settings


@app.post('/api/ai/upload')
async def upload(files: list[UploadFile] = File(...)):
    result = []
    for file in files:
        raw = await file.read()
        if len(raw) > 12 * 1024 * 1024:
            raise HTTPException(422, '图片过大')
        url = await product.save_ai_image_to_output({'type': 'b64', 'value': base64.b64encode(raw).decode(), 'mime_type': 'image/png'}, prefix='character_upload_')
        result.append({'url': url, 'name': file.filename, 'kind': 'image'})
    return {'files': result}


@app.post('/api/canvas-image-tasks')
async def generate(request: Request):
    if not args.live:
        raise HTTPException(503, '隔离验证未启用真实生成；启动服务时需指定 --live')
    if len(submitted) >= args.live_limit:
        raise HTTPException(429, '本轮真实生成验证次数已用完')
    payload = product.OnlineImageRequest(**(await request.json()))
    accepted = await product.create_canvas_image_task(payload)
    submitted.append({'task_id': accepted['task_id'], 'payload': payload.model_dump(), 'created_at': time.time()})
    write('submitted.json', submitted)
    return accepted


@app.get('/api/canvas-image-tasks/{identifier}')
async def task(identifier: str):
    try:
        value = await product.get_canvas_image_task(identifier)
    except HTTPException as exc:
        cached = OUT / f'{identifier}.json'
        if exc.status_code != 404 or not cached.is_file() or not identifier.startswith('canvas_img_'):
            raise
        value = json.loads(cached.read_text(encoding='utf-8'))
    if value.get('status') == 'succeeded':
        folder = OUT / identifier
        folder.mkdir(exist_ok=True)
        for index, url in enumerate(value.get('result', {}).get('images', [])):
            source = product.output_file_from_url(url)
            if source:
                shutil.copy2(source, folder / f'result-{index+1}{Path(source).suffix or ".png"}')
        write(f'{identifier}.json', value)
    return value


@app.get('/output/{filename:path}')
def output(filename: str):
    path = product.output_file_from_url('/output/' + filename)
    if not path or not Path(path).is_file():
        raise HTTPException(404)
    return FileResponse(path)


@app.get('/api/media-preview')
def preview(url: str):
    path = product.output_file_from_url(url)
    if not path or not Path(path).is_file():
        raise HTTPException(404)
    return FileResponse(path)


@app.get('/assets/{filename:path}')
def asset(filename: str):
    return preview('/assets/' + filename)


@app.get('/validation/state')
def state():
    return {'live': args.live, 'submitted': len(submitted), 'limit': args.live_limit,
            'projects': list(projects), 'web_root': str(args.web_root.resolve())}


@app.get('/validation/theme', response_class=HTMLResponse)
def theme_validation():
    return '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>角色设计器主题验证</title>
    <link rel="stylesheet" href="/static/css/studio-unified.css"><script defer src="/static/js/theme.js"></script>
    <style>body{font-family:system-ui;padding:40px;background:var(--studio-bg);color:var(--studio-text)}button{padding:12px 24px;margin-right:12px;border:1px solid var(--studio-border-strong);border-radius:8px;background:var(--studio-control);color:var(--studio-text);cursor:pointer}</style></head>
    <body><h1>软件主题适配验证</h1><p>切换本隔离验证窗口的主题，再进入正式画布检查角色设计页。</p>
    <button onclick="StudioTheme.set('light');location.href='/static/canvas.html?id=character-sheet-integration'">浅色</button>
    <button onclick="StudioTheme.set('dark');location.href='/static/canvas.html?id=character-sheet-integration'">深色</button>
    <button onclick="StudioTheme.set('pure-white');location.href='/static/canvas.html?id=character-sheet-integration'">纯白</button></body></html>'''


@app.api_route('/api/{rest:path}', methods=['GET', 'POST'])
def fallback(rest: str):
    return {'tasks': [], 'items': [], 'canvases': [], 'bindings': {}, 'libraries': [], 'missing': []}


app.mount('/static', StaticFiles(directory=args.web_root.resolve()), name='web')
if __name__ == '__main__':
    import uvicorn
    print(f'角色设定节点隔离验证：http://127.0.0.1:{args.port}/', flush=True)
    uvicorn.run(app, host='127.0.0.1', port=args.port, access_log=False)
