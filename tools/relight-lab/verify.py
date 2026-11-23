"""验证真实深度缓存、PNG存储、画布持久化和隔离服务边界。"""
from io import BytesIO
import json
from pathlib import Path
import time

import numpy as np
from PIL import Image
import requests

BASE='http://127.0.0.1:3026'
ROOT=Path(__file__).resolve().parents[2]


def main():
    checks=[]
    def check(name, condition):
        assert condition, name
        checks.append(name)
    status=requests.get(BASE+'/api/relight-lab/status',timeout=5).json()
    check('独立存储且禁止在线生成',status['isolated'] and not status['generation_enabled'] and Path(status['data_dir']).resolve()!=ROOT/'data')
    check('复用现有模型且校验通过',status['model_ready'] and Path(status['model_dir']).resolve()==ROOT/'data/system/models/depth')
    # 横图验证，使用真实上游照片，避免仅验证一个空白或合成深度。
    with Image.open(ROOT/'tools/relight-lab/sample.jpg') as source:
        image=source.resize((640,400))
        buffer=BytesIO();image.save(buffer,format='PNG');content=buffer.getvalue()
    uploaded=requests.post(BASE+'/api/ai/upload',files={'files':('verify-landscape.png',content,'image/png')},timeout=10)
    uploaded.raise_for_status();file=uploaded.json()['files'][0]
    downloaded=requests.get(BASE+file['url'],timeout=5)
    check('真实PNG上传与回读保持尺寸',Image.open(BytesIO(downloaded.content)).size==(640,400) and file['natural_w']==640)
    before=requests.get(BASE+'/api/relight-lab/status',timeout=5).json()['depth_inferences']
    r=requests.post(BASE+'/api/depth/estimate',files={'file':('verify.png',content,'image/png')},timeout=60)
    r.raise_for_status()
    depth=np.array(Image.open(BytesIO(r.content)))
    check('现有模型真实推理且深度非平面',depth.shape==(400,640) and int(depth.max())-int(depth.min())>180 and float(depth.std())>10)
    second=requests.post(BASE+'/api/depth/estimate',files={'file':('verify.png',content,'image/png')},timeout=10)
    check('同图缓存复用且字节一致',second.headers['X-Depth-Cache']=='hit' and r.content==second.content)
    after=requests.get(BASE+'/api/relight-lab/status',timeout=5).json()['depth_inferences']
    check('缓存命中不重复推理',after-before==(1 if r.headers['X-Depth-Cache']=='miss' else 0))
    canvas_id='verify-'+str(time.time_ns())
    project={'id':canvas_id,'title':'打光菜单与下游验证','viewport':{'x':70,'y':130,'scale':0.7},'connections':[],
        'nodes':[{'id':'verify-image','type':'image','x':0,'y':0,'w':420,'h':320,'url':file['url'],'name':'横图验证.png'},
            {'id':'verify-output','type':'output','x':0,'y':560,'w':420,'h':330,'images':[{'url':file['url'],'name':'已有图片结果.png','kind':'image'}]}]}
    saved=requests.put(BASE+'/api/canvases/'+canvas_id,json=project,timeout=10);saved.raise_for_status()
    actual=requests.get(BASE+'/api/canvases/'+canvas_id,timeout=5).json()['canvas']
    check('隔离画布可保存与恢复',actual['nodes']==project['nodes'] and actual['connections']==[])
    stored=Path(status['data_dir'])/'canvases'/f'{canvas_id}.json'
    check('保存确实落入独立数据目录',stored.is_file() and json.loads(stored.read_text(encoding='utf-8'))['id']==canvas_id)
    blocked=requests.post(BASE+'/api/canvas/generate',json={'prompt':'隔离边界验证'},timeout=5)
    check('在线生成调用被隔离服务拒绝',blocked.status_code==503)
    bad=requests.post(BASE+'/api/depth/estimate',files={'file':('invalid.png',b'not an image','image/png')},timeout=5)
    check('无效图片有明确错误',bad.status_code==400)
    report={'checks':checks,'count':len(checks),'canvas_url':BASE+'/static/canvas.html?id='+canvas_id,
        'depth_std':float(depth.std()),'model':r.headers.get('X-Depth-Model'),'data_dir':status['data_dir']}
    output=ROOT/'本地资料/产出/验证输出/relight-lab-verification';output.mkdir(exist_ok=True,parents=True)
    (output/'api-verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False,indent=2))


if __name__=='__main__': main()
