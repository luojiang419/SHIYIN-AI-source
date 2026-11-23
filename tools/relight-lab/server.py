"""真实画布资源 + 独立演示数据 + 现有深度推理，不加载正式账号/数据库/密钥。"""
import argparse
from email.parser import BytesParser
from email.policy import default
import hashlib
import importlib.util
from io import BytesIO
import json
import mimetypes
from pathlib import Path
import sys
import threading
import time
from http.server import ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

from PIL import Image, ImageOps
import numpy as np

LAB = Path(__file__).resolve().parent
ROOT = LAB.parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(LAB))
from canvas_overlay import canvas_js, canvas_html
from canvas_core.depth_models import DepthModelManager
from canvas_core.depth_inference import DepthInference

spec = importlib.util.spec_from_file_location('canvas_fixture', ROOT / 'tests/support/canvas_startup_fixture.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
MAX_BYTES = 25 * 1024 * 1024


def initial_project(canvas_id):
    return {'id':canvas_id,'title':'重新打光 · 隔离演示','kind':'classic','project':'default',
        'updated_at':int(time.time()),'viewport':{'x':85,'y':140,'scale':0.85},
        'connections':[{'id':'demo-light-input','from':'relight-source','to':'relight-demo'}],
        'nodes':[
            {'id':'relight-source','type':'image','x':0,'y':0,'w':360,'h':420,'url':'/relight-lab/sample.jpg','name':'示例原图.jpg','width':896,'height':896},
            {'id':'relight-demo','type':'relight','x':600,'y':0,'w':520,'h':560},
        ]}


class Handler(fixture.Handler):
    def send(self, value, status=200, mime='application/json', headers=None):
        body = value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode()
        try:
            self.send_response(status)
            self.send_header('Content-Type', mime)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('X-Relight-Lab', 'isolated')
            for key, val in (headers or {}).items(): self.send_header(key, str(val))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError): pass

    def file(self, path):
        if not path.is_file(): return self.send({'detail':'文件不存在'},404)
        return self.send(path.read_bytes(),mime=mimetypes.guess_type(path.name)[0] or 'application/octet-stream')

    def project(self, canvas_id):
        if not canvas_id.replace('-','').replace('_','').isalnum() or len(canvas_id)>100:
            raise ValueError('画布标识无效')
        path=self.server.data_dir/'canvases'/f'{canvas_id}.json'
        with self.server.lock:
            if path.is_file(): return json.loads(path.read_text(encoding='utf-8'))
        return initial_project(canvas_id)

    def do_GET(self):
        path=unquote(urlsplit(self.path).path)
        if path in {'/','/demo'}:
            self.send_response(302); self.send_header('Location','/static/canvas.html?id=relight-demo'); self.end_headers(); return
        if path=='/static/canvas.html': return self.send(canvas_html().encode(),mime='text/html; charset=utf-8')
        if path=='/static/js/canvas.js': return self.send(canvas_js().encode(),mime='application/javascript')
        if path.startswith('/relight-editor/'):
            name=path.removeprefix('/relight-editor/') or 'index.html'
            file=(ROOT/'static/relight-editor'/name).resolve()
            if not file.is_relative_to(ROOT/'static/relight-editor'): return self.send({},404)
            return self.file(file)
        if path.startswith('/relight-lab/'):
            name=path.removeprefix('/relight-lab/')
            if name not in {'node.css','demo.js','sample.jpg'}: return self.send({},404)
            return self.file(LAB/name)
        if path.startswith('/lab-media/'):
            file=(self.server.data_dir/'media'/Path(path).name).resolve()
            if not file.is_relative_to(self.server.data_dir/'media'): return self.send({},404)
            return self.file(file)
        if path.startswith('/api/canvases/'):
            try: project=self.project(path.split('/')[3])
            except ValueError as exc: return self.send({'detail':str(exc)},400)
            if path.endswith('/meta'): return self.send({'id':project['id'],'updated_at':project['updated_at']})
            return self.send({'canvas':project})
        if path=='/api/depth/status' or path=='/api/depth/model/status':
            return self.send({'ready':self.server.model_ready,'model':'depth-anything-v2-small-onnx-fp16'})
        if path=='/api/relight-lab/status':
            return self.send({'isolated':True,'data_dir':str(self.server.data_dir),'model_dir':str(self.server.model_manager.model_root),
                'model_ready':self.server.model_ready,'depth_inferences':self.server.depth_count,'generation_enabled':False})
        return super().do_GET()

    def read_body(self):
        length=int(self.headers.get('Content-Length',0))
        if length<=0 or length>MAX_BYTES: raise ValueError('文件大小需在 0～25MB 之间')
        return self.rfile.read(length)

    def uploaded_files(self, body):
        message=BytesParser(policy=default).parsebytes(('Content-Type: '+self.headers.get('Content-Type','')+'\r\nMIME-Version: 1.0\r\n\r\n').encode()+body)
        return [(part.get_filename(),part.get_payload(decode=True)) for part in message.iter_parts() if part.get_filename()]

    def do_POST(self):
        path=urlsplit(self.path).path
        try:
            body=self.read_body() if int(self.headers.get('Content-Length',0)) else b''
            if path in {'/api/ai/upload','/api/depth/estimate'}:
                files=self.uploaded_files(body)
                if not files: raise ValueError('请选择图片')
                if path=='/api/depth/estimate': return self.estimate(files[0][1])
                results=[]
                for name,content in files:
                    with Image.open(BytesIO(content)) as raw:
                        if raw.width*raw.height>40_000_000: raise ValueError('演示图片不能超过4000万像素')
                        image=ImageOps.exif_transpose(raw).convert('RGBA' if 'A' in raw.getbands() else 'RGB')
                        buffer=BytesIO();image.save(buffer,format='PNG')
                        png=buffer.getvalue();key=hashlib.sha256(png).hexdigest()+'.png'
                        (self.server.data_dir/'media'/key).write_bytes(png)
                        results.append({'url':'/lab-media/'+key,'name':Path(name).name,'natural_w':image.width,'natural_h':image.height,'width':image.width,'height':image.height,'kind':'image','mime':'image/png'})
                return self.send({'files':results})
            if path=='/api/canvases':
                payload=json.loads(body or b'{}');canvas_id='lab-'+str(time.time_ns())
                value=initial_project(canvas_id);value['title']=payload.get('title','隔离画布')
                self.persist(canvas_id,value);return self.send({'canvas':value})
            if path.endswith('/touch') or path.endswith('/check'): return self.send({'missing':[],'canvas':{'id':path.split('/')[3],'updated_at':int(time.time())}})
            return self.send({'detail':'隔离演示未启用在线图片/视频生成'},503)
        except (ValueError, OSError, Image.DecompressionBombError) as exc: return self.send({'detail':str(exc)},400)
        except Exception as exc:
            print(f'演示请求失败：{exc}',flush=True)
            return self.send({'detail':str(exc)},500)

    def estimate(self, content):
        if not self.server.model_ready: return self.send({'detail':'未找到现有深度模型，请通过 --model-dir 指定已安装的深度模型目录'},503)
        key=hashlib.sha256(content).hexdigest()+'.png'
        target=self.server.data_dir/'depth-cache'/key
        with self.server.depth_lock:
            hit=target.is_file()
            if not hit:
                with Image.open(BytesIO(content)) as raw:
                    if raw.width*raw.height>40_000_000: raise ValueError('演示图片不能超过4000万像素')
                    image=ImageOps.exif_transpose(raw).convert('RGB')
                    if max(image.size)/min(image.size)>8: raise ValueError('请使用宽高比在 1:8 到 8:1 之间的图片')
                    image.thumbnail((1280,1280))
                    result=self.server.depth.render(np.array(image))
                Image.fromarray(result.image_gray).save(target,format='PNG')
                self.server.depth_count+=1
        return self.send(target.read_bytes(),mime='image/png',headers={'X-Depth-Cache':'hit' if hit else 'miss','X-Depth-Model':'depth-anything-v2-small-onnx-fp16'})

    def persist(self, canvas_id, value):
        # project() 先验证 id，避免 URL 路径进入文件系统。
        self.project(canvas_id)
        path=self.server.data_dir/'canvases'/f'{canvas_id}.json'
        with self.server.lock:
            temporary=path.with_suffix('.tmp')
            temporary.write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8');temporary.replace(path)

    def do_PUT(self):
        path=urlsplit(self.path).path
        if not path.startswith('/api/canvases/'): return super().do_PUT()
        try:
            canvas_id=path.split('/')[3]
            payload=json.loads(self.read_body())
            value={**self.project(canvas_id),**payload,'id':canvas_id,'updated_at':int(time.time()),'revision':int(time.time()*1000)}
            self.persist(canvas_id,value)
            return self.send({'canvas':value})
        except (ValueError,OSError) as exc: return self.send({'detail':str(exc)},400)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,default=3026)
    parser.add_argument('--data-dir',type=Path,default=ROOT/'本地资料/产出/验证输出/relight-lab-data')
    parser.add_argument('--model-dir',type=Path,default=ROOT/'data/system/models/depth')
    args=parser.parse_args()
    data_dir=args.data_dir.resolve()
    # 演示服务从不接受正式用户数据目录。
    protected=(ROOT/'data').resolve()
    if data_dir==protected or data_dir.is_relative_to(protected) or protected.is_relative_to(data_dir):
        parser.error('--data-dir 必须是独立于正式 data 的目录')
    if not (ROOT/'static/relight-editor/index.html').is_file(): parser.error('请先执行 npm ci 与 npm run build（frontend目录）')
    canvas_js();canvas_html()
    for name in ['canvases','media','depth-cache']: (data_dir/name).mkdir(parents=True,exist_ok=True)
    server=ThreadingHTTPServer(('127.0.0.1',args.port),Handler)
    fixture.CONFIG['image_models']=['生成未启用']
    fixture.CONFIG['api_providers']=[{'id':'custom','name':'隔离演示','enabled':True,'image_models':['生成未启用']}]
    server.data_dir=data_dir;server.lock=threading.RLock();server.depth_lock=threading.Lock();server.depth_count=0
    server.model_manager=DepthModelManager(args.model_dir)
    server.model_ready=server.model_manager.verify_installed()
    server.depth=DepthInference(server.model_manager)
    server.config_delay=0;server.capability_delay=0;server.fail_config_once=False
    print(f'重新打光隔离演示：http://127.0.0.1:{args.port}/demo\n独立数据：{data_dir}\n复用深度模型：{args.model_dir}，就绪={server.model_ready}',flush=True)
    server.serve_forever()


if __name__=='__main__': main()
