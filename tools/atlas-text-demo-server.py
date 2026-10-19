"""当前 Atlas 真实页面的隔离文本演示服务；在线生成在已登录宿主执行。"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from canvas_core.atlas import ai_provider
from canvas_core.atlas.shiyin_bridge import create_router

DATA = ROOT / '.codex-artifacts/atlas-text-real-page/data'
CASE = ROOT / '输出/重构视界文本替换-当前牛仔裤-GRSAI-GPT25-20261019'
DATA.mkdir(parents=True, exist_ok=True)
app = FastAPI(title='重构视界真实页面 · 文本替换演示')
app.include_router(create_router(data_root=lambda: DATA, provider=lambda _: {}, provider_key=lambda _: '',
                                providers=lambda: [], image_protocol=lambda *_: 'gemini'))


def no_generation(*args, **kwargs):
    raise ai_provider.ProviderError('文本演示不提交模型请求；真实案例由已登录宿主生成后载入')


ai_provider.configure_runtime(generate=no_generation, analyze=no_generation, credential=lambda: '')
preferences = {}


@app.api_route('/api/personal-preferences', methods=['GET', 'PUT'])
async def prefs(request: Request):
    if request.method == 'PUT':
        preferences.update(await request.json())
    return preferences


@app.get('/api/text-demo/case')
def case():
    record = CASE / 'case.json'
    if not record.exists():
        raise HTTPException(404, '真实生成案例尚未准备完成')
    data = json.loads(record.read_text(encoding='utf-8'))
    data['image_url'] = '/api/text-demo/assets/original.png'
    if (CASE / 'background-patch.png').is_file():
        data['background_patch_url'] = '/api/text-demo/assets/background-patch.png'
    return data


@app.get('/api/text-demo/assets/{name}')
def asset(name: str):
    if name not in {'original.png', 'replaced.png', 'comparison.png', 'background-patch.png'} or not (CASE / name).is_file():
        raise HTTPException(404, '案例图片不存在')
    return FileResponse(CASE / name)


@app.get('/reference.jpg')
def reference():
    return FileResponse(ROOT / 'atlas-reconstruct-vision/atlas-architecture-package/reference.jpg')


app.mount('/static', StaticFiles(directory=ROOT / 'static'), name='shared-static')
app.mount('/', StaticFiles(directory=ROOT / 'static/atlas', html=True), name='formal-atlas')

if __name__ == '__main__':
    import uvicorn
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8963)
    args = parser.parse_args()
    uvicorn.run(app, host='127.0.0.1', port=args.port, access_log=False)
