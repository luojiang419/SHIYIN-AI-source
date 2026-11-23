"""用安装版离线图库验证真实同步；只写指定图库缓存，不读取账号或提交模型任务。"""
import argparse
from pathlib import Path
import sys
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from canvas_core.pose_gallery_cache import register_pose_gallery_cache

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port',type=int,default=8975)
parser.add_argument('--data-root',type=Path,default=Path('D:/Program Files/SHIYIN AI/data'))
parser.add_argument('--baseline-web',type=Path,default=Path('D:/Program Files/SHIYIN AI/app/web'))
args=parser.parse_args()
app=FastAPI(docs_url=None,redoc_url=None)
manager=register_pose_gallery_cache(app,{'APP_PATHS':SimpleNamespace(data_root=args.data_root,web_root=args.baseline_web)})

@app.get('/api/account/me')
def account():return {'account':{'id':'gallery-cache-validation','is_admin':True}}

@app.get('/api/runtime/providers')
def providers():return {'providers':[{'id':'validation','name':'验证平台','enabled':True,'image_models':['verification-only']} ]}

@app.api_route('/api/{path:path}',methods=['GET','POST'])
def fixture(path:str):return {'items':[],'libraries':[],'works':[],'tasks':[]}

app.mount('/static',StaticFiles(directory=ROOT/'static'),name='web')
if __name__=='__main__':
    import uvicorn
    uvicorn.run(app,host='127.0.0.1',port=args.port,access_log=False)
