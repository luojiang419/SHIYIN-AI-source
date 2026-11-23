"""当前 Atlas 真实页面的普通文本工具隔离演示服务。"""
import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from canvas_core.atlas import ai_provider
from canvas_core.atlas.shiyin_bridge import create_router

DATA = ROOT / '.codex-artifacts/atlas-text-real-page/data'
DATA.mkdir(parents=True, exist_ok=True)
app = FastAPI(title='重构视界真实页面 · 普通文本工具演示')
app.include_router(create_router(data_root=lambda: DATA, provider=lambda _: {}, provider_key=lambda _: '',
                                providers=lambda: [], image_protocol=lambda *_: 'gemini'))


def no_generation(*args, **kwargs):
    raise ai_provider.ProviderError('普通文本演示不提交模型请求')


ai_provider.configure_runtime(generate=no_generation, analyze=no_generation, credential=lambda: '')
preferences = {}


@app.api_route('/api/personal-preferences', methods=['GET', 'PUT'])
async def prefs(request: Request):
    if request.method == 'PUT':
        preferences.update(await request.json())
    return preferences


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
