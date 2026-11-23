"""正式批量换装源码协议验收：不注入节点代码、不加载账号、不连接供应商。"""
import argparse
import importlib.util
import json
from pathlib import Path
import threading
import time
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

LAB=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('outfit_demo',LAB/'server.py')
demo=importlib.util.module_from_spec(spec);spec.loader.exec_module(demo)

class Handler(demo.base.Handler):
    def send(self,*args,**kwargs):
        try:return super().send(*args,**kwargs)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):return
    def project(self,canvas_id):
        path=self.server.data_dir/'canvases'/f'{canvas_id}.json'
        if not canvas_id.replace('-','').isalnum():raise ValueError('无效画布标识')
        if path.is_file():return json.loads(path.read_text(encoding='utf-8'))
        data=demo.initial_project(canvas_id)
        data['title']='批量换装 · 正式源码协议验收'
        for node in data['nodes']:
            node.pop('batchDemoOwner',None)
            if node['id']=='outfit-batch':node['title']='批量换装'
        path.write_text(json.dumps(data,ensure_ascii=False),encoding='utf-8')
        return data

    def do_GET(self):
        path=urlsplit(self.path).path
        if path=='/static/canvas.html':
            html=(demo.ROOT/'static/canvas.html').read_text(encoding='utf-8')
            html=html.replace('</body>','<div style="position:fixed;right:18px;top:18px;z-index:200;background:var(--card-solid);color:var(--text);padding:8px 12px;border-radius:20px;font-size:12px">正式源码协议验收 · 供应商模拟 · 不计费</div></body>')
            return self.send(html.encode(),mime='text/html; charset=utf-8')
        if path.startswith('/batch-outfit-lab/assets/'):
            return self.file(LAB/'assets'/Path(path).name)
        if path=='/outfit-fixture/requests':return self.send({'requests':self.server.requests})
        if path.startswith('/api/canvas-image-tasks/'):
            task=self.server.tasks.get(path.rsplit('/',1)[-1])
            if not task:return self.send({'detail':'原任务不存在'},404)
            index=task['payload']['prompt_context']['batch_index']
            if time.time()-task['created']<self.server.delay+(5-index)*.1:return self.send({'status':'running'})
            if index==2 and task['attempt']==1:return self.send({'status':'failed','error':'协议验收：模拟第3项失败'})
            ref=task['payload']['reference_images'][0]['url']
            return self.send({'status':'succeeded','result':{'images':[ref+'?outfit-fixture='+task['id']]}})
        return super().do_GET()

    def do_POST(self):
        if urlsplit(self.path).path!='/api/canvas-image-tasks':return super().do_POST()
        payload=json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))))
        key=payload.get('prompt_context',{}).get('batch_outfit_request_id')
        task_id='canvas_img_'+str(key)
        with self.server.lock:
            if task_id in self.server.tasks:return self.send({'task_id':task_id,'reused':True})
            index=payload['prompt_context']['batch_index']
            canvas_id=payload['prompt_context'].get('batch_outfit_canvas_id')
            attempt=1+sum(t['payload']['prompt_context']['batch_index']==index and t['payload']['prompt_context'].get('batch_outfit_canvas_id')==canvas_id for t in self.server.tasks.values())
            self.server.tasks[task_id]={'id':task_id,'payload':payload,'created':time.time(),'attempt':attempt}
            self.server.requests.append({'id':task_id,'payload':payload,'attempt':attempt})
        return self.send({'task_id':task_id,'status':'queued'})

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--port',type=int,default=3032);parser.add_argument('--delay',type=float,default=2);parser.add_argument('--data-dir',type=Path);args=parser.parse_args()
    class FixtureServer(ThreadingHTTPServer):
        request_queue_size=128
    server=FixtureServer(('127.0.0.1',args.port),Handler)
    server.data_dir=args.data_dir or demo.ROOT/'本地资料/产出/验证输出/batch-outfit-production-data'
    for name in ['canvases','media']:(server.data_dir/name).mkdir(parents=True,exist_ok=True)
    server.lock=threading.Lock();server.config_delay=server.capability_delay=0;server.fail_config_once=False;server.mock_generation=False
    server.tasks={};server.requests=[];server.delay=args.delay
    print(f'正式源码协议验收 http://127.0.0.1:{args.port}/static/canvas.html?id=outfit-production',flush=True)
    server.serve_forever()
