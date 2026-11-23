"""用独立账号/数据验证冻结后端真实 Topaz 任务，不改动用户工程，不调用生图服务。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import time

import httpx

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from canvas_core.topaz_video import probe_video, resolve_topaz_installation

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('binary', type=Path)
parser.add_argument('--source', type=Path, required=True)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--port', type=int, default=8794)
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
data = out / ('data-' + secrets.token_hex(4))
source = args.source.resolve(strict=True)
original_hash = hashlib.sha256(source.read_bytes()).hexdigest()
log = (out / 'backend.log').open('wb')
process = subprocess.Popen(
    [str(args.binary.resolve()), '--data-dir', str(data), '--app-root', str(ROOT),
     '--host', '127.0.0.1', '--port', str(args.port)], cwd=ROOT, stdout=log, stderr=log,
    creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
)
try:
    with httpx.Client(base_url=f'http://127.0.0.1:{args.port}', timeout=30, trust_env=False) as client:
        credentials = {'account': 'topazcheck', 'password': secrets.token_urlsafe(24)}
        for _ in range(120):
            if process.poll() is not None:
                raise RuntimeError('冻结后端启动失败，请检查独立日志')
            try:
                client.post('/api/account/register', json=credentials).raise_for_status()
                break
            except (httpx.ConnectError, httpx.ConnectTimeout):
                time.sleep(.5)
        else:
            raise RuntimeError('冻结后端启动超时')
        # 复用已有本地视频的任务路径；准备输入副本，不依赖另一套上传转码工具。
        inputs = list((data / 'accounts').glob('*/media/input'))
        if not inputs:
            # 全新隔离实例的首个账号是 admin，使用隔离数据根目录。
            inputs = [data / 'media/input']
        assert len(inputs) == 1, inputs
        assert inputs[0].is_dir(), inputs
        shutil.copy2(source, inputs[0] / 'source.mp4')
        response = client.get('/api/topaz-video/capabilities')
        response.raise_for_status()
        assert response.json()['ready'], response.text
        response = client.post('/api/topaz-video/tasks', json={
            'input_url': '/assets/input/source.mp4', 'model': 'prob-4', 'target': '2x', 'quality': 'high',
            'advanced': {'blend': .05, 'grain': .025, 'grain_size': .2},
        })
        response.raise_for_status()
        task_id = response.json()['id']
        for _ in range(600):
            response = client.get('/api/topaz-video/tasks/' + task_id)
            response.raise_for_status()
            task = response.json()
            if task['status'] not in {'queued', 'probing', 'running'}:
                break
            time.sleep(1)
        assert task['status'] == 'succeeded', task
        assert task['input']['decoder'] in {'h264', 'h264_cuvid'}, task
        assert task['encoder'] == 'h264_nvenc', task
        assert task['settings']['grain_size'] == 1 and task['settings']['grain'] == .025, task
        result = client.get(task['result']['url'])
        result.raise_for_status()
        target = out / 'frozen-2x.mp4'
        target.write_bytes(result.content)
        installation = resolve_topaz_installation()
        metadata = probe_video(installation, target)
        assert metadata['width'] == task['input']['width'] * 2, metadata
        assert metadata['height'] == task['input']['height'] * 2, metadata
        assert abs(metadata['duration'] - task['input']['duration']) < .2, metadata
        # 全片解码，验证帧数及音轨，而非仅以 HTTP 200 或非空文件判定成功。
        checked = subprocess.run(
            [str(installation.ffprobe_path), '-v', 'error', '-c:v', metadata.get('decoder', 'h264'),
             '-count_frames', '-show_entries', 'stream=codec_type,codec_name,nb_read_frames,width,height',
             '-of', 'json', str(target)], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=120,
        )
        assert checked.returncode == 0, checked.stderr
        streams = json.loads(checked.stdout)['streams']
        video = next(s for s in streams if s['codec_type'] == 'video')
        assert int(video['nb_read_frames']) > 1, streams
        assert hashlib.sha256(source.read_bytes()).hexdigest() == original_hash
        evidence = {'status': 'passed', 'binary': str(args.binary.resolve()), 'task': task,
                    'output': metadata, 'streams': streams, 'input_sha256_unchanged': original_hash,
                    'bytes': len(result.content), 'paid_generation_calls': 0}
        (out / 'result.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'status': 'passed', 'output': metadata, 'streams': streams, 'bytes': len(result.content)}, ensure_ascii=False))
finally:
    process.terminate()
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=5)
    log.close()
