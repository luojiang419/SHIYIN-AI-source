"""正式冻结后端+真实本机代理验证；不连接收费平台。"""
import argparse
import base64
import io
import json
import os
from pathlib import Path
import secrets
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import httpx
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]


class Endpoint(BaseHTTPRequestHandler):
    def handle_call(self):
        self.server.calls.append({'method': self.command, 'path': self.path, 'has_auth': bool(self.headers.get('Authorization'))})
        if self.command == 'POST':
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            image = next(p['inlineData']['data'] for p in body['contents'][0]['parts'] if 'inlineData' in p)
            raw = json.dumps({'candidates': [{'content': {'parts': [{'inlineData': {'mimeType': 'image/png', 'data': image}}]}}]}).encode()
        else:
            raw = json.dumps({'object': 'list', 'data': [{'id': 'local-test-model', 'type': 'chat'}]}).encode()
        self.send_response(401 if self.command == 'HEAD' else 200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(raw)
    do_GET = do_HEAD = do_POST = handle_call
    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--app-root', default=str(ROOT))
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--browser', action='store_true')
    args = parser.parse_args(); args.output.mkdir(parents=True, exist_ok=True)
    servers = []
    for _ in range(2):
        server = ThreadingHTTPServer(('127.0.0.1', 0), Endpoint); server.calls = []
        threading.Thread(target=server.serve_forever, daemon=True).start(); servers.append(server)
    direct, proxy = servers
    base = f'http://127.0.0.1:{direct.server_port}'
    proxy_url = f'http://127.0.0.1:{proxy.server_port}'
    env = dict(os.environ, HTTP_PROXY=proxy_url, HTTPS_PROXY=proxy_url, ALL_PROXY=proxy_url, NO_PROXY='', http_proxy=proxy_url, https_proxy=proxy_url, all_proxy=proxy_url, no_proxy='')
    log = (args.output/'backend.log').open('wb')
    process = subprocess.Popen([str(args.binary.resolve()), '--data-dir', str((args.output/'data').resolve()), '--app-root', args.app_root, '--host', '127.0.0.1', '--port', '8985', '--runtime-mode', 'desktop'], cwd=ROOT, env=env, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        with httpx.Client(base_url='http://127.0.0.1:8985', trust_env=False, timeout=60) as client:
            for _ in range(120):
                if process.poll() is not None:
                    raise RuntimeError('冻结后端退出，检查backend.log')
                try:
                    if client.get('/api/health').status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                time.sleep(.5)
            else:
                raise TimeoutError('后端启动超时')
            client.post('/api/account/register', json={'account': 'network'+secrets.token_hex(4), 'password': secrets.token_urlsafe(20)}).raise_for_status()
            card = {'id': 'network-test', 'name': '连接方式测试', 'base_url': base, 'protocol': 'openai', 'chat_models': ['local-test-model'], 'api_key': 'local-test-only'}
            response = client.put('/api/providers/cards/network-test', json=card).raise_for_status().json()
            restored = client.get('/api/providers').raise_for_status().json()
            assert next(p for p in restored['providers'] if p['id'] == 'network-test')['connection_mode'] == 'auto', restored
            checks = []
            for mode in ('auto', 'direct', 'proxy'):
                saved = client.put('/api/providers/cards/network-test', json={**card, 'connection_mode': mode}).raise_for_status().json()
                assert saved['provider']['connection_mode'] == mode
                before_d, before_p = len(direct.calls), len(proxy.calls)
                result = client.post('/api/providers/test-connection', json={'provider_id': 'network-test', 'base_url': base, 'protocol': 'openai', 'connection_mode': mode}).raise_for_status().json()
                assert result['ok'], result
                d, p = len(direct.calls)-before_d, len(proxy.calls)-before_p
                assert (p > 0 and d == 0) if mode == 'proxy' else (d > 0 and p == 0), (mode, d, p)
                checks.append({'mode': mode, 'direct_requests': d, 'proxy_requests': p})
            # 尚未保存的地址与方式：公网直连不可达，先探测代理再获取模型。
            before = len(proxy.calls)
            result = client.post('/api/providers/fetch-models', json={'provider_id': 'network-test', 'base_url': 'http://unreachable-network-test.invalid', 'protocol': 'openai', 'connection_mode': 'auto', 'api_key': 'local-test-only'}).raise_for_status().json()
            assert proxy.calls[before]['method'] == 'HEAD' and not proxy.calls[before]['has_auth'], proxy.calls[before:]
            assert any(c['method'] == 'GET' for c in proxy.calls[before:]), result
            invalid = client.put('/api/providers/cards/network-test', json={**card, 'connection_mode': 'invalid'})
            assert invalid.status_code == 400, invalid.text
            # Atlas正式图片POST也采用所选代理，模型替身只返回输入图，不调用外部服务。
            client.put('/api/providers/cards/network-image', json={'id': 'network-image', 'name': '隔离图片', 'base_url': 'http://unreachable-network-image.invalid', 'protocol': 'gemini', 'connection_mode': 'proxy', 'image_models': ['local-image'], 'api_key': 'local-test-only'}).raise_for_status()
            picture = io.BytesIO(); Image.new('RGB', (256, 256), '#526879').save(picture, format='PNG')
            document = client.post('/api/atlas/documents', files={'image': ('test.png', picture.getvalue(), 'image/png')}).raise_for_status().json()
            document['slots'] = [{'slot_id': 'SLOT_01', 'name': '测试区域', 'kind': 'scene', 'bbox': [40, 40, 100, 100], 'z_index': 1}]
            document['reviewed'] = True
            document = client.put('/api/atlas/documents/'+document['document_id'], json=document).raise_for_status().json()
            local = '/api/atlas/documents/'+document['document_id']+'/local'
            draft = client.put(local+'/drafts/SLOT_01', json={'prompt': '只修改此区域', 'target': 'region', 'expected_revision': 0}).raise_for_status().json()
            mask = client.post(local+'/masks', json={'slot_id': 'SLOT_01', 'draft_revision': draft['revision']}).raise_for_status().json()
            for _ in range(100):
                mask = client.get(local+'/masks/'+mask['id']).raise_for_status().json()
                if mask['status'] not in ('queued', 'running'):
                    break
                time.sleep(.1)
            assert mask['status'] == 'succeeded', mask
            job = client.post('/api/atlas/jobs/prepare', json={'document_id': document['document_id'], 'version': document['version'], 'mode': 'precise', 'bindings': {'SLOT_01': []}, 'mask_ids': {'SLOT_01': mask['id']}, 'provider_id': 'network-image', 'model': 'local-image', 'resolution': '2K', 'auto_apply': True}).raise_for_status().json()
            count_before_image = len(proxy.calls)
            client.post('/api/atlas/jobs/'+job['job_id']+'/run').raise_for_status()
            for _ in range(200):
                job = client.get('/api/atlas/jobs/'+job['job_id']).raise_for_status().json()
                if job['status'] not in ('queued', 'running'):
                    break
                time.sleep(.1)
            assert job['status'] == 'succeeded', job
            assert sum(c['method'] == 'POST' for c in proxy.calls[count_before_image:]) == 1, proxy.calls[count_before_image:]
            client.put('/api/providers/cards/network-test', json={**card, 'connection_mode': 'auto'}).raise_for_status()
            state = {'cookies': [{'name': c.name, 'value': c.value, 'domain': c.domain, 'path': c.path, 'httpOnly': True, 'secure': False, 'sameSite': 'Lax'} for c in client.cookies.jar], 'origins': []}
            (args.output/'browser-state.json').write_text(json.dumps(state), encoding='utf-8')
            if args.browser:
                browser_env = dict(os.environ, API_NETWORK_TEST_URL='http://127.0.0.1:8985', API_NETWORK_TEST_STATE=str((args.output/'browser-state.json').resolve()), API_NETWORK_TEST_OUTPUT=str(args.output.resolve()))
                subprocess.run(['node', 'tests/api-connection-mode.cjs'], cwd=ROOT, env=browser_env, check=True)
            result = {'passed': True, 'checks': checks, 'auto_public_fallback': True, 'probe_no_api_key': True, 'invalid_mode_rejected': True, 'old_defaults_auto': True, 'atlas_image_post_once_via_proxy': True, 'external_api_calls': 0}
            (args.output/'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8'); print(json.dumps(result))
    finally:
        process.terminate()
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill(); process.wait(timeout=5)
        log.close()
        for server in servers:
            server.shutdown(); server.server_close()


if __name__ == '__main__':
    main()
