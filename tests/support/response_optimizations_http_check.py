"""对隔离后端做真实LAN/loopback压缩、媒体Range与上游编码透传检查。"""
import gzip
import io
import json
import threading
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import requests
from PIL import Image

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--lan-url',required=True)
parser.add_argument('--loopback-url',default='http://127.0.0.1:8997')
parser.add_argument('--video-sample',type=Path,default=Path('.codex-tmp/task333/range-sample.mp4'))
args=parser.parse_args()
lan=args.lan_url.rstrip('/')
loop=args.loopback_url.rstrip('/')
credentials={'account':'network333','password':'network-fixture'}
def session(base):
    client=requests.Session();client.trust_env=False
    response=client.post(base+'/api/account/register',json=credentials)
    if response.status_code!=201:client.post(base+'/api/account/login',json=credentials).raise_for_status()
    return client
remote,local=session(lan),session(loop)
resource='/static/js/canvas.js?v=task333-network'
def raw(client,url):
    with client.get(url,headers={'Accept-Encoding':'gzip'},stream=True,timeout=20) as response:
        response.raise_for_status()
        return response.headers.copy(),response.raw.read()
headers,encoded=raw(remote,lan+resource)
local_headers,uncompressed=raw(local,loop+resource)
assert headers.get('Content-Encoding')=='gzip'
assert not local_headers.get('Content-Encoding')
assert gzip.decompress(encoded)==uncompressed
assert (int(headers['Content-Length'])==len(encoded)) if 'Content-Length' in headers else headers.get('Transfer-Encoding')=='chunked'
out=io.BytesIO();Image.new('RGB',(2400,1600),'blue').save(out,format='PNG')
uploaded=remote.post(lan+'/api/ai/upload',files={'files':('network.png',out.getvalue(),'image/png')});uploaded.raise_for_status()
image=uploaded.json()['files'][0]
with remote.get(lan+'/api/media-preview',params={'url':image['url'],'w':512,'rev':image['media_revision']},stream=True) as preview:
    assert preview.status_code==200 and not preview.headers.get('Content-Encoding')
    assert 'immutable' in preview.headers.get('Cache-Control','')
    preview_bytes=len(preview.raw.read())
video=remote.post(lan+'/api/ai/upload',files={'files':('network.mp4',args.video_sample.read_bytes(),'video/mp4')});video.raise_for_status()
video_url=video.json()['files'][0]['url']
ranged=remote.get(lan+video_url,headers={'Range':'bytes=0-1023','Accept-Encoding':'gzip'})
assert ranged.status_code==206 and len(ranged.content)==1024 and not ranged.headers.get('Content-Encoding')
payload=b'controlled-image-payload-'*10000
compressed=gzip.compress(payload)
class Upstream(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200);self.send_header('Content-Type','image/png');self.send_header('Content-Encoding','gzip')
        self.send_header('Content-Length',str(len(compressed)));self.end_headers();self.wfile.write(compressed)
    def log_message(self,*_args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),Upstream)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    proxied=remote.get(lan+'/api/download-output',params={'url':f'http://127.0.0.1:{server.server_port}/sample.png','inline':'true'},timeout=10)
    proxied.raise_for_status();assert proxied.content==payload
    assert int(proxied.headers['Content-Length'])==len(compressed) and proxied.headers['Content-Encoding']=='gzip'
finally:server.shutdown();server.server_close()
result={'ok':True,'text_before_bytes':len(uncompressed),'text_after_bytes':len(encoded),'preview_bytes':preview_bytes,'range_bytes':len(ranged.content),'range_status':ranged.status_code,'upstream_original_bytes':len(payload),'upstream_wire_bytes':len(compressed)}
print(json.dumps(result))
