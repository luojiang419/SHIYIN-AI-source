"""使用隔离数据启动正式后端并验证深度与静态资源，--serve 保留供界面验收。"""
import argparse
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import numpy as np
from PIL import Image
import requests

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=3027)
    parser.add_argument('--serve', action='store_true')
    parser.add_argument('--backend', type=Path, help='使用构建或安装目录中的冻结后端测试')
    parser.add_argument('--report-dir', type=Path, help='专用隔离验收目录，不得指向用户data')
    args = parser.parse_args()
    work = (args.report_dir or ROOT / '本地资料/产出/验证输出/relight-production-verification').resolve()
    protected = (ROOT / 'data').resolve()
    if work == protected or work.is_relative_to(protected) or protected.is_relative_to(work):
        raise RuntimeError('验收目录必须与正式data隔离')
    work.mkdir(parents=True, exist_ok=True)
    data = work / 'data'
    data.mkdir(parents=True, exist_ok=True)
    # 验收仅使用新数据，不执行旧版便携目录迁移。
    manifest = data / 'manifest.json'
    if not manifest.exists():
        manifest.write_text(json.dumps({'schema_version':1,'migration':{'version':1,'status':'complete'}}),encoding='utf-8')
    elif json.loads(manifest.read_text(encoding='utf-8')).get('migration',{}).get('status') != 'complete':
        raise RuntimeError('验收目录存在未完成迁移，先核对回滚再重新初始化manifest')
    models = data / 'system/models/depth'
    models.mkdir(parents=True, exist_ok=True)
    # 权重只读复用，不下载、不改原manifest；同盘硬链接不重复占用50MB。
    for name in ['model_fp16.onnx', 'model_fp16.onnx_data']:
        target = models / name
        if not target.exists():
            os.link(ROOT / 'data/system/models/depth' / name, target)
    env = dict(os.environ, CANVAS_DATA_DIR=str(data), CANVAS_PORTABLE_ROOT=str(work),
               CANVAS_APP_ROOT=str(ROOT), CANVAS_DEPTH_AUTO_DOWNLOAD='0',
               CANVAS_DWPOSE_AUTO_DOWNLOAD='0', PYTHONUTF8='1')
    base = f'http://127.0.0.1:{args.port}'
    try:
        requests.get(base + '/api/health', timeout=.3)
    except requests.ConnectionError:
        pass
    else:
        raise RuntimeError('验证端口已占用，请选择其他端口')
    log = (work / 'backend.log').open('wb')
    command = [str(args.backend.resolve())] if args.backend else [sys.executable, '-m', 'uvicorn', 'main:app']
    command += ['--host', '127.0.0.1', '--port', str(args.port)]
    if args.backend:
        command += ['--data-dir', str(data), '--app-root', str(ROOT), '--portable-root', str(work), '--runtime-mode', 'desktop']
    process = subprocess.Popen(command,
        cwd=ROOT, env=env, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    try:
        for _ in range(200):
            if process.poll() is not None:
                raise RuntimeError(f'正式后端退出，请检查 {work / "backend.log"}')
            try:
                if requests.get(base + '/api/health', timeout=.5).ok:
                    break
            except requests.RequestException:
                pass
            time.sleep(.1)
        else:
            raise RuntimeError('正式后端启动超时')
        session = requests.Session()
        response = session.post(base + '/api/account/register', json={'account':'RelightFixture','password':'fixture-only'}, timeout=15)
        if not response.ok:
            response = session.post(base + '/api/account/login', json={'account':'RelightFixture','password':'fixture-only'}, timeout=15)
        response.raise_for_status()
        checks = []

        def check(name, condition):
            assert condition, name
            checks.append(name)

        with Image.open(ROOT / 'tools/relight-lab/sample.jpg') as source:
            image = source.resize((640, 400))
            buffer = BytesIO()
            image.save(buffer, format='PNG')
        content = buffer.getvalue()
        r = requests.post(base+'/api/depth/estimate', files={'file':('input.png',content,'image/png')},timeout=10)
        check('未登录深度请求受保护',r.status_code==401)
        r = session.post(base+'/api/depth/estimate',files={'file':('bad.png',b'invalid','image/png')},timeout=10)
        check('无效输入明确返回400',r.status_code==400)
        started=time.monotonic()
        r = session.post(base+'/api/depth/estimate',files={'file':('input.png',content,'image/png')},timeout=90)
        r.raise_for_status()
        depth = np.asarray(Image.open(BytesIO(r.content)))
        check('真实全画面深度保持尺寸且非平面',depth.shape==(400,640) and float(depth.std())>10)
        check('模型标识准确且首次未命中',r.headers.get('X-Depth-Model')=='depth-anything-v2-small-onnx-fp16' and r.headers.get('X-Depth-Cache')=='miss')
        first_ms=round((time.monotonic()-started)*1000)
        started=time.monotonic()
        r2=session.post(base+'/api/depth/estimate',files={'file':('input.png',content,'image/png')},timeout=15)
        check('重复打开复用深度PNG缓存',r2.ok and r2.headers.get('X-Depth-Cache')=='hit' and r.content==r2.content)
        cache_ms=round((time.monotonic()-started)*1000)
        html=session.get(base+'/static/canvas.html').text
        check('正式画布加载正式打光模块','/static/js/canvas-relight-node.js' in html and '/relight-lab/' not in html)
        from html.parser import HTMLParser

        class Assets(HTMLParser):
            def __init__(self):
                super().__init__(); self.paths=[]
            def handle_starttag(self, tag, attrs):
                for key,value in attrs:
                    if key in {'src','href'} and value.startswith('/static/relight-editor/assets/'):
                        self.paths.append(value)

        editor=session.get(base+'/static/relight-editor/index.html');editor.raise_for_status()
        assets=Assets();assets.feed(editor.text)
        check('正式编辑器与全部构建资源可读取',len(assets.paths)==2 and all(session.get(base+path).ok for path in assets.paths))
        r=session.post(base+'/api/ai/upload',files={'files':('input.png',content,'image/png')},timeout=15);r.raise_for_status()
        file=r.json()['files'][0]
        check('正式账号上传真实图片',file.get('natural_w',file.get('width'))==640 and file.get('natural_h',file.get('height'))==400 and session.get(base+file['url']).ok)
        r=session.post(base+'/api/canvases',json={'title':'重新打光 · 正式集成验收'},timeout=15);r.raise_for_status()
        canvas_id=r.json()['canvas']['id']
        project={'title':'重新打光 · 正式集成验收','viewport':{'x':50,'y':150,'scale':.65},'nodes':[
            {'id':'source','type':'image','x':0,'y':0,'w':400,'h':320,'url':file['url'],'name':'打光输入.png','natural_w':640,'natural_h':400},
            {'id':'light','type':'relight','x':560,'y':0,'w':520,'h':560},
            {'id':'downstream','type':'output','x':560,'y':680,'w':520,'h':350,'images':[]}],
            'connections':[{'id':'source-light','from':'source','to':'light'},{'id':'light-output','from':'light','to':'downstream'}]}
        r=session.put(base+'/api/canvases/'+canvas_id,json=project,timeout=15);r.raise_for_status()
        saved=session.get(base+'/api/canvases/'+canvas_id).json()['canvas']
        check('正式账号工程保存节点和连线',len(saved['nodes'])==3 and len(saved['connections'])==2)
        report={'checks':checks,'count':len(checks),'data_dir':str(data),'backend':str(args.backend.resolve()) if args.backend else 'source', 'pid':process.pid,'canvas_id':canvas_id,
            'canvas_url':base+'/static/canvas.html?id='+canvas_id,'first_depth_ms':first_ms,'cached_depth_ms':cache_ms,'depth_std':float(depth.std())}
        (work/'api-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(report,ensure_ascii=False,indent=2),flush=True)
        if args.serve:
            process.wait()
    finally:
        if process.poll() is None:
            process.terminate()
            try:process.wait(timeout=10)
            except subprocess.TimeoutExpired:process.kill();process.wait()
        log.close()


if __name__=='__main__':
    main()
