"""隔离数据启动候选后端，验证真实登录、图库目录和本地图片，不提交生成任务。"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import time

import requests
from PIL import Image

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('candidate',type=Path)
parser.add_argument('--report',type=Path,required=True)
parser.add_argument('--port',type=int,default=8978)
args=parser.parse_args()
root=Path(__file__).resolve().parents[1]
stage=root/'.codex-tmp/gallery-release-smoke'
stage.mkdir(parents=True,exist_ok=True)
exe=stage/'canvas-backend.exe'
shutil.copy2(args.candidate,exe)
internal=stage/'_internal'
if not internal.exists():
    import os
    os.symlink('D:/Program Files/SHIYIN AI/app/backend/canvas-backend/_internal',internal,target_is_directory=True)
with socket.socket() as probe:probe.bind(('127.0.0.1',args.port))
token=secrets.token_hex(32)
data=stage/'data'
commands=[str(exe),'--host','127.0.0.1','--port',str(args.port),'--data-dir',str(data),'--app-root','D:/Program Files/SHIYIN AI/app',
          '--portable-root',str(stage),'--runtime-mode','server','--desktop-token',token,'--parent-pid',str(__import__('os').getpid())]
environment=__import__('os').environ.copy()
environment.update(CANVAS_DWPOSE_AUTO_DOWNLOAD='0',CANVAS_DEPTH_AUTO_DOWNLOAD='0')
base=f'http://127.0.0.1:{args.port}'
session=requests.Session()
report={}
with (stage/'stdout.log').open('wb') as stdout,(stage/'stderr.log').open('wb') as stderr:
    process=subprocess.Popen(commands,cwd=stage,env=environment,stdout=stdout,stderr=stderr,creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        for _ in range(100):
            if process.poll() is not None:raise RuntimeError('候选后端提前退出')
            try:
                if session.get(base+'/api/health',timeout=.5).status_code==200:break
            except requests.RequestException:pass
            time.sleep(.2)
        else:raise RuntimeError('候选后端未就绪')
        credential={'account':'galleryreleasevalidation','password':'REDACTED_SECRET'}
        registered=session.post(base+'/api/account/register',json=credential,timeout=10)
        if registered.status_code==409:registered=session.post(base+'/api/account/login',json=credential,timeout=10)
        assert registered.status_code in (200,201)
        status=session.get(base+'/api/pose-gallery/sync',timeout=10)
        assert status.status_code==200
        counts={}
        for kind in ['portrait','costume','pose']:
            response=session.get(base+'/api/pose-gallery/catalog/'+kind,timeout=10)
            assert response.status_code==200
            rows=response.json();counts[kind]=len(rows)
            image=session.get(base+'/api/pose-gallery/files/'+rows[0]['缩略图'],timeout=10)
            assert image.status_code==200
            with Image.open(io.BytesIO(image.content)) as decoded:decoded.verify()
        report={'health':200,'api':200,'catalog_counts':counts,'local_images_decoded':3,'model_requests':0,
                'candidate_sha256':hashlib.sha256(exe.read_bytes()).hexdigest()}
    finally:
        try:session.post(base+'/api/runtime/shutdown',headers={'x-desktop-token':token},timeout=5)
        except requests.RequestException:pass
        try:process.wait(timeout=15)
        except subprocess.TimeoutExpired:pass
args.report.parent.mkdir(parents=True,exist_ok=True)
args.report.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False))
