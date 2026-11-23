"""真实画布双输入批量节点隔离演示，不导入 main 或任何账号/密钥。"""
import argparse
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import threading
import time
import uuid
from http.server import ThreadingHTTPServer
from urllib.parse import unquote,urlsplit

LAB=Path(__file__).resolve().parent
ROOT=LAB.parents[1]
spec=importlib.util.spec_from_file_location('batch_lab_base',ROOT/'tools/group-order-lab/server.py')
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
base.fixture.CONFIG={'image_models':['gemini-3-pro-image-preview'],'api_providers':[{'id':'shiying','name':'shiying','enabled':True,'image_models':['gemini-3-pro-image-preview'],'chat_models':[],'video_models':[]}]}

def initial_project(canvas_id):
    def image(key,x,y,name):
        return {'id':key,'type':'image','x':x,'y':y,'w':240,'h':240,'preserveOutputThumbnailSize':True,'url':f'/batch-outfit-lab/assets/{key}.png','name':name,'kind':'image'}
    people=[image(f'person-{i:02}',104+(i-1)%3*268,238+(i-1)//3*268,f'人物{i}'+(' · 腰部近景' if i==5 else '')) for i in range(1,6)]
    garments=[image('top',104,1058,'白色上衣'),image('skirt',372,1058,'牛仔裙'),image('boots',104,1326,'白色长靴')]
    batch={'id':'outfit-batch','type':'batchGenerator','title':'批量换装 · 双输入演示','x':1100,'y':180,'w':660,'batchMode':'shared-outfit','apiProvider':'shiying','model':'gemini-3-pro-image-preview','ratio':'portrait43','resolution':'2k',
           'batchOutfit':{'roles':{'top':'top','skirt':'bottom','boots':'boots'},'overrides':{'person-05':{'excluded':['boots'],'framing':'close'}},'preserve':{'identity':True,'pose':True,'scene':True,'frame':True},'instruction':'','simulateFailure':True}}
    if canvas_id=='legacy-batch':
        batch.pop('batchMode');batch.pop('batchOutfit');batch['prompt']='旧版逐图处理：连接到此节点的每张图独立执行。'
    return {'id':canvas_id,'title':'批量节点 · 双输入与逐项例外演示','kind':'classic','project':'default','updated_at':int(time.time()),'viewport':{'x':30,'y':100,'scale':.47},
        'nodes':[{'id':'title','type':'text','x':80,'y':10,'w':2400,'text':'双输入批量换装：5 张目标 × 1 套衣物 = 5 项','textStyle':{'size':34}},
            {'id':'targets','type':'group','title':'A · 目标图片（5张）','x':80,'y':180,'w':824,'h':590,'platformLayoutVersion':1,'items':[p['id'] for p in people]},*people,
            {'id':'garments','type':'group','title':'B · 共享衣物（3件，不增加任务数）','x':80,'y':1000,'w':556,'h':590,'platformLayoutVersion':1,'items':[p['id'] for p in garments]},*garments,
            batch,{'id':'batch-results','type':'output','title':'模拟任务结果 · 不代表生图成片','x':1980,'y':180,'w':600,'h':600,'images':[],'batchDemoOwner':'outfit-batch'},
            {'id':'note','type':'text','x':80,'y':1710,'w':2500,'text':'真实画布隔离演示：可拖线、重排、修改单品角色、配置逐项例外和查看最终请求。执行仅模拟调度，无模型费用。','textStyle':{'size':26}}],
        'connections':[{'id':'targets-to-batch','from':'targets','to':'outfit-batch',**({'inputRole':'batch-targets'} if canvas_id!='legacy-batch' else {})},
            {'id':'garments-to-batch','from':'garments','to':'outfit-batch',**({'inputRole':'batch-shared'} if canvas_id!='legacy-batch' else {})},
            {'id':'batch-to-results','from':'outfit-batch','to':'batch-results'}]}

class Handler(base.Handler):
    def send(self,value,status=200,mime='application/json'):
        try:return super().send(value,status,mime)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):return

    def project(self,canvas_id):
        if not canvas_id.replace('-','').replace('_','').isalnum() or len(canvas_id)>100:raise ValueError('无效画布标识')
        path=self.server.data_dir/'canvases'/f'{canvas_id}.json'
        with self.server.lock:
            if path.is_file():return json.loads(path.read_text(encoding='utf-8'))
            data=initial_project(canvas_id);path.write_text(json.dumps(data,ensure_ascii=False),encoding='utf-8');return data

    def do_GET(self):
        path=unquote(urlsplit(self.path).path)
        if path=='/':
            self.send_response(302);self.send_header('Location','/static/canvas.html?id=batch-outfit-demo');self.end_headers();return
        if path=='/static/canvas.html':
            html=(ROOT/'static/canvas.html').read_text(encoding='utf-8')
            html=html.replace('</head>','<link rel="stylesheet" href="/batch-outfit-lab/demo.css"></head>')
            html=html.replace('</body>','<script defer src="/batch-outfit-lab/planner.js"></script><script defer src="/batch-outfit-lab/demo.js"></script></body>')
            return self.send(html.encode(),mime='text/html; charset=utf-8')
        if path=='/static/js/canvas.js':
            source=(ROOT/'static/js/canvas.js').read_text(encoding='utf-8')
            anchor='\n    renderNode,\n'
            if source.count(anchor)!=1:return self.send({'detail':'真实画布渲染入口已变化，需更新演示适配'},500)
            source=source.replace(anchor,'\n    renderNode:(...args)=>renderNode(...args),\n')
            return self.send(source.encode(),mime='application/javascript; charset=utf-8')
        if path.startswith('/batch-outfit-lab/'):
            file=(LAB/path.removeprefix('/batch-outfit-lab/')).resolve()
            if file.is_relative_to(LAB) and file.is_file() and file.suffix in {'.js','.css','.png'}:return self.file(file)
            return self.send({},404)
        if path=='/api/batch-outfit-lab/status':return self.send({'isolated':True,'paid_generation':False,'port':self.server.server_port})
        if path.startswith('/api/batch-outfit-lab/runs/'):
            run_id=path.rsplit('/',1)[-1]
            with self.server.lock:
                file=self.server.data_dir/'runs'/f'{run_id}.json'
                if not file.is_file():return self.send({'detail':'任务不存在'},404)
                run=json.loads(file.read_text(encoding='utf-8'));elapsed=time.time()-run['attempt_started']
                for task in run['tasks']:
                    if task['status'] not in {'queued','running'}:continue
                    duration=1.0+(len(run['tasks'])-task['index'])*.22
                    task['status']='running' if elapsed<duration else ('failed' if task['index']==2 and task['attempt']==1 and run['simulate_failure'] else 'succeeded')
                    if task['status']=='failed':task['error']='演示：第3项模拟失败，可单独重试'
                run['status']='running' if any(t['status'] in {'queued','running'} for t in run['tasks']) else 'complete'
                file.write_text(json.dumps(run,ensure_ascii=False),encoding='utf-8')
            return self.send(run)
        return super().do_GET()

    def do_POST(self):
        path=urlsplit(self.path).path
        if not path.startswith('/api/batch-outfit-lab/'):
            return super().do_POST()
        size=int(self.headers.get('Content-Length',0))
        if not 0<size<=1024*1024:return self.send({'detail':'请求过大或为空'},400)
        try:
            payload=json.loads(self.rfile.read(size))
            if path=='/api/batch-outfit-lab/runs':
                tasks=payload.get('tasks') or []
                if not 1<=len(tasks)<=100 or any(not t.get('prompt') or not 2<=len(t.get('reference_images') or [])<=14 for t in tasks):raise ValueError('任务计划不完整或参考数量无效')
                if len({t['id'] for t in tasks})!=len(tasks):raise ValueError('重复任务标识')
                run={'id':uuid.uuid4().hex,'created_at':time.time(),'attempt_started':time.time(),'status':'running','simulate_failure':bool(payload.get('simulateFailure')),'mode':'simulation','settings':copy.deepcopy(payload.get('settings') or {}),'tasks':copy.deepcopy(tasks)}
                for t in run['tasks']:t.update(status='queued',attempt=1)
                with self.server.lock:(self.server.data_dir/'runs'/f'{run["id"]}.json').write_text(json.dumps(run,ensure_ascii=False),encoding='utf-8')
                return self.send(run)
            if path.endswith('/retry'):
                run_id=path.split('/')[-2]
                if len(run_id)!=32 or not all(c in '0123456789abcdef' for c in run_id):raise ValueError('无效任务标识')
                with self.server.lock:
                    file=self.server.data_dir/'runs'/f'{run_id}.json'
                    run=json.loads(file.read_text(encoding='utf-8'))
                    if run['status']=='running':raise ValueError('请等待本轮完成')
                    failed=[t for t in run['tasks'] if t['status']=='failed']
                    if not failed:raise ValueError('没有失败项')
                    for t in failed:t.update(status='queued',attempt=t['attempt']+1,error='')
                    run.update(status='running',attempt_started=time.time())
                    file.write_text(json.dumps(run,ensure_ascii=False),encoding='utf-8')
                return self.send(run)
            return self.send({},404)
        except (ValueError,KeyError,OSError) as exc:return self.send({'detail':str(exc)},400)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--port',type=int,default=3031);parser.add_argument('--data-dir',type=Path,default=ROOT/'本地资料/产出/验证输出/batch-outfit-lab-data');args=parser.parse_args()
    server=ThreadingHTTPServer(('127.0.0.1',args.port),Handler)
    server.data_dir=args.data_dir.resolve()
    for folder in ['canvases','media','runs']:(server.data_dir/folder).mkdir(parents=True,exist_ok=True)
    server.lock=threading.Lock();server.config_delay=server.capability_delay=0;server.fail_config_once=False;server.mock_generation=False
    print(f'真实批量节点隔离演示 http://127.0.0.1:{args.port}/',flush=True);server.serve_forever()
