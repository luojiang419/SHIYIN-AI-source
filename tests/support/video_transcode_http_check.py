"""隔离账号导入真实HEVC，检查快速返回、H.264播放文件与Range响应。"""
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
BASE = os.getenv('CANVAS_TRANSCODE_REAL_URL', 'http://127.0.0.1:8994')
SAMPLE = ROOT / '本地资料/测试/任务333/video-hevc.mov'
TOOLS = json.loads((ROOT / '.codex-tmp/task333/ffmpeg-tools.json').read_text(encoding='utf-8'))


def run():
    with httpx.Client(base_url=BASE, timeout=30) as client:
        credentials = {'account': 'transcodereal333', 'password': 'transcode-real-test'}
        if client.post('/api/account/register', json=credentials).status_code != 201:
            assert client.post('/api/account/login', json=credentials).status_code == 200
        with SAMPLE.open('rb') as source:
            started = time.perf_counter()
            response = client.post('/api/ai/upload', files={'files': ('hevc.mov', source, 'video/quicktime')})
            elapsed = time.perf_counter() - started
        assert response.status_code == 200, response.text[:300]
        item = response.json()['files'][0]
        assert elapsed < 0.5, f'上传等待 {elapsed * 1000:.1f}ms'
        assert item.get('transcode', {}).get('status') in {'pending', 'processing'}
        identifier = item['transcode']['id']
        deadline = time.monotonic() + 20
        result = None
        while time.monotonic() < deadline:
            status = client.get('/api/media-transcodes/' + identifier)
            assert status.status_code == 200, status.text[:300]
            result = status.json()
            if result['status'] in {'ready', 'failed'}:
                break
            time.sleep(0.05)
        assert result['status'] == 'ready', result
        proxy_url = result.get('preview_url')
        assert proxy_url and proxy_url != item['url']
        partial = client.get(proxy_url, headers={'Range': 'bytes=0-63'})
        assert partial.status_code == 206 and len(partial.content) == 64
        assert partial.headers.get('content-range', '').startswith('bytes 0-63/')
        original = client.get(item['url']).content
        assert hashlib.sha256(original).digest() == hashlib.sha256(SAMPLE.read_bytes()).digest()
        downloaded = client.get(proxy_url).content
        path = ROOT / '本地资料/测试/任务333/video-playback.mp4'
        path.write_bytes(downloaded)
        probe = subprocess.run([TOOLS['ffprobe'], '-v', 'error', '-select_streams', 'v:0', '-show_entries',
            'stream=codec_name,pix_fmt,width,height', '-of', 'json', str(path)], capture_output=True, check=True,
            creationflags=0x08000000 if os.name == 'nt' else 0)
        stream = json.loads(probe.stdout)['streams'][0]
        assert stream['codec_name'] == 'h264' and stream['pix_fmt'] == 'yuv420p'
        report = {'upload_ms': round(elapsed * 1000, 2), 'range_status': partial.status_code,
                  'original_bytes': len(original), 'proxy_bytes': len(downloaded), 'stream': stream, 'original_unchanged': True}
        output = Path(os.getenv('CANVAS_TRANSCODE_REPORT', str(ROOT / '.codex-tmp/task333/transcode-http.json')))
        output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    run()
