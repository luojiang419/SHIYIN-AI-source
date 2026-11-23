"""真实冻结后端的离线 SAM 准备、分割和透明导出；数据与用户目录隔离。"""
import argparse
import base64
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import time

import httpx
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('binary', type=Path)
parser.add_argument('--component-root', type=Path, required=True, help='已下载组件目录，只读复用，不重新下载')
parser.add_argument('--source', type=Path, help='可选真实图片；默认生成独立几何测试图片')
parser.add_argument('--output', type=Path, default=root / '.codex-tmp/cutout-frozen-check')
parser.add_argument('--port', type=int, default=8793)
args = parser.parse_args()
binary = args.binary.resolve()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
data = out / ('data-' + secrets.token_hex(4))
component = data / 'system/components/cutout-runtime'
component.mkdir(parents=True)
shutil.copy2(args.component_root / 'current.json', component / 'current.json')
# Junction 只读复用大模型；账号和测试输出在独立目录，禁止写入组件字节码缓存。
link, target = component / 'installations', (args.component_root / 'installations').resolve()
if os.name == 'nt':
    subprocess.run(['powershell', '-NoProfile', '-Command',
                    "New-Item -ItemType Junction -Path '" + str(link).replace("'", "''") +
                    "' -Target '" + str(target).replace("'", "''") + "' | Out-Null"], check=True)
else:
    link.symlink_to(target, target_is_directory=True)
env = dict(os.environ, HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', PYTHONDONTWRITEBYTECODE='1')
log = (out / 'backend.log').open('wb')
process = subprocess.Popen(
    [str(binary), '--app-root', str(root), '--data-dir', str(data), '--host', '127.0.0.1', '--port', str(args.port)],
    env=env, cwd=root, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
)
try:
    with httpx.Client(base_url=f'http://127.0.0.1:{args.port}', timeout=httpx.Timeout(180, connect=1), trust_env=False) as client:
        credentials = {'account': 'cutoutcheck', 'password': secrets.token_urlsafe(24)}
        for _ in range(120):
            if process.poll() is not None:
                raise RuntimeError(f'冻结后端启动失败：{process.returncode}')
            try:
                response = client.post('/api/account/register', json=credentials)
                response.raise_for_status()
                break
            except (httpx.ConnectError, httpx.ConnectTimeout):
                time.sleep(.5)
        else:
            raise RuntimeError('冻结后端启动超时')
        # 与自动蒙版弹窗使用同一入口，必须实际加载 SAM，而非只检查文件存在。
        client.post('/api/atlas/local/model/install').raise_for_status()
        for _ in range(360):
            response = client.get('/api/atlas/local/capabilities')
            response.raise_for_status()
            preparation = response.json()
            if preparation['installation']['status'] != 'running':
                break
            time.sleep(.5)
        assert preparation['installation']['status'] == 'succeeded', preparation
        assert preparation['fashion']['loaded'], preparation
        if args.source:
            source = Image.open(args.source).convert('RGB')
        else:
            source = Image.new('RGB', (512, 384), '#e0e0e0')
            ImageDraw.Draw(source).ellipse((140, 60, 370, 330), fill='#cc2020')
        encoded = io.BytesIO()
        source.save(encoded, 'PNG')
        response = client.post('/api/cutout/api/images', files={'image': ('test.png', encoded.getvalue(), 'image/png')})
        response.raise_for_status()
        session = response.json()
        body = {'session_id': session['session_id'], 'points': [{'x': source.width // 2, 'y': source.height // 2, 'label': 1}]}
        for endpoint in ['segment', 'export/cutout']:
            response = client.post('/api/cutout/api/' + endpoint, json=body)
            assert response.status_code == 200, (endpoint, response.status_code, response.text[:2000])
            if endpoint == 'segment':
                mask = Image.open(io.BytesIO(base64.b64decode(response.json()['mask'].split(',', 1)[1])))
                assert mask.size == source.size and mask.getextrema() == (0, 255)
                mask.save(out / 'mask.png')
        image = Image.open(io.BytesIO(response.content))
        assert image.size == source.size
        assert image.mode == 'RGBA' and image.getextrema()[3] == (0, 255)
        image.save(out / 'cutout.png')
        client.delete('/api/cutout/api/images/' + session['session_id']).raise_for_status()
        result = {'status': 'passed', 'binary': str(binary), 'component_root': str(args.component_root.resolve()),
                  'offline': True, 'atlas_model_prepared': True, 'mask_size': list(mask.size),
                  'export_mode': image.mode, 'alpha_range': list(image.getextrema()[3]), 'paid_generation_calls': 0}
        (out / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(result, ensure_ascii=False))
finally:
    process.terminate()
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)
    log.close()
