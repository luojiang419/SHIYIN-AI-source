"""宿主隔离验收fixture：复制为测试portable root的backend_entry.py。

在同目录mode.txt写fail/timeout/ready，分别验证提前退出、健康超时和重试成功。
通过PYTHONPATH指向仓库；不要把此入口部署到正式安装目录。
"""
from pathlib import Path
from fastapi import FastAPI
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from canvas_core.runtime import run_uvicorn

mode_file = Path(__file__).with_name('mode.txt')
def mode():
    return mode_file.read_text(encoding='utf-8').strip() if mode_file.exists() else 'ready'

if mode() == 'fail':
    raise RuntimeError('task333 controlled startup failure')

app = FastAPI()
@app.get('/api/health')
def health():
    return JSONResponse({'status':'pending'}, status_code=503) if mode() == 'timeout' else {'status':'ok'}

@app.get('/api/auth/bootstrap')
def bootstrap():
    return RedirectResponse('/')

@app.get('/')
def index():
    return HTMLResponse('<html><body><h1>验证服务已就绪</h1></body></html>')

if __name__ == '__main__':
    run_uvicorn(app)
