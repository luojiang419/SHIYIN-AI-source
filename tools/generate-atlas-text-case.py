"""使用已登录宿主的 GRSAI GPT-Image-2.5 生成一份真实文本替换案例；已有任务只恢复查询。"""
import hashlib
import base64
import argparse
import http.cookiejar
import json
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / '输出/重构视界文本替换-当前牛仔裤-GRSAI-GPT25-20261019'
OUTPUT.mkdir(parents=True, exist_ok=True)
REPORT = OUTPUT / 'generation.json'
BASE = 'http://127.0.0.1:3000'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
client.open(BASE + '/api/auth/bootstrap', timeout=15).read()


def api(path, payload=None):
    request = urllib.request.Request(BASE + path, json.dumps(payload).encode() if payload is not None else None,
                                     {'Content-Type': 'application/json'})
    return json.loads(client.open(request, timeout=45).read())


def save(record):
    REPORT.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding='utf-8')


prompt = '''Edit this exact reference image, the existing Wide Leg Jeans Women ecommerce collage. This is NOT a request to create another design.
Remove ONLY the single large headline at the very top: the black italic words "Wide Leg" and the large blue words "Jeans Women". The original source canvas is 770x884 and the headline region is approximately x=30,y=12,width=710,height=81. Restore the cream paper texture behind those letters naturally, with no visible rectangle or blur.
Preserve the central woman's original hair and head wherever they overlap the lower edge of the headline. Do not remove or deform her hair. Preserve all people, faces, garments, jeans, photographs, product crops, collage positions, border, logo, small captions, the Jeans Inseam line, and the Stretchy Denim Fabric banner exactly as in the reference.
Do NOT add new words. Do NOT add a blank label, card, title bar, colored rectangle, or new layout. The result is the same existing collage with ONLY its large top headline erased and the textured paper behind it restored. Match original framing and aspect ratio; nothing else should move or change.'''


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--retry-known-failure',action='store_true')
    args=parser.parse_args()
    if args.retry_known_failure and REPORT.exists():
        previous=json.loads(REPORT.read_text(encoding='utf-8'))
        if previous.get('status')!='failed' or 'excessive system load' not in str(previous.get('error','')):
            raise RuntimeError('只允许针对已明确失败的上游过载任务重试，不重提未知或成功任务')
        attempt=1
        while (OUTPUT/f'generation-failed-{attempt}.json').exists():attempt+=1
        REPORT.rename(OUTPUT/f'generation-failed-{attempt}.json')
    if REPORT.exists():
        record = json.loads(REPORT.read_text(encoding='utf-8'))
        if record.get('status') == 'succeeded' and (OUTPUT / 'ai-erased.png').exists():
            print(json.dumps({'status': 'already_succeeded', 'task_id': record['task_id']}, ensure_ascii=False), flush=True)
            return
        if not record.get('task_id'):
            raise RuntimeError('已有提交标记但缺少任务ID，禁止自动重复提交；请先核对宿主任务记录')
    else:
        config = api('/api/runtime/config')
        provider = next(p for p in config['api_providers'] if p['id'] == 'grsai')
        if provider.get('enabled') is False or 'gpt-image-2.5' not in provider.get('image_models', []):
            raise RuntimeError('GRSAI GPT-Image-2.5 未配置，未发起请求')
        source=OUTPUT/'original.png'
        if not source.is_file():
            raise RuntimeError('请先把当前项目牛仔裤原图保存为案例目录original.png，不自动更换素材')
        reference={'url':'data:image/png;base64,'+base64.b64encode(source.read_bytes()).decode(),'kind':'image','mime':'image/png','name':'当前项目牛仔裤原图.png','asset_index':1}
        record = {'status': 'submitting', 'provider_id': 'grsai', 'model': 'gpt-image-2.5', 'requested_size': '1536x1760', 'count': 1, 'created_at': time.time(),'source_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'operation':'erase-original-title'}
        save(record)
        (OUTPUT / 'prompt.txt').write_text(prompt, encoding='utf-8')
        submitted = api('/api/canvas-image-tasks', {'provider_id': 'grsai', 'model': 'gpt-image-2.5', 'prompt': prompt,
                         'size': '1536x1760', 'quality': 'high', 'n': 1, 'reference_images': [reference], 'auto_optimize_prompt': False})
        record.update(task_id=submitted['task_id'], status=submitted['status'])
        save(record)
        if submitted.get('provider_id') != 'grsai' or submitted.get('model') != 'gpt-image-2.5':
            raise RuntimeError('宿主实际模型与请求不符，停止操作')
        print(json.dumps({'status': 'submitted', 'task_id': record['task_id'], 'provider': 'grsai', 'model': 'gpt-image-2.5'}), flush=True)
    deadline = time.monotonic() + 900
    previous = ''
    while time.monotonic() < deadline:
        task = api('/api/canvas-image-tasks/' + record['task_id'])
        state = task['status']
        if state != previous:
            print(json.dumps({'status': state, 'elapsed_seconds': round(time.time() - record['created_at'])}), flush=True)
            previous = state
        record['status'] = state
        save(record)
        if state == 'succeeded':
            result = task['result']
            if result.get('provider_id') != 'grsai' or result.get('model') != 'gpt-image-2.5':
                raise RuntimeError('生成结果平台或模型不符，不采纳')
            url = result['images'][0]
            if not url.startswith('/') or url.startswith('//'):
                raise RuntimeError('生成结果不是宿主本地保存地址')
            raw = client.open(BASE + url, timeout=60).read()
            from PIL import Image
            import io
            image = Image.open(io.BytesIO(raw))
            image.save(OUTPUT / 'ai-erased.png')
            record.update(status='succeeded', actual_provider_id=result['provider_id'], actual_model=result['model'],
                          size=list(image.size), generated_file=str(OUTPUT / 'ai-erased.png'),
                          sha256=hashlib.sha256((OUTPUT / 'ai-erased.png').read_bytes()).hexdigest(),
                          generation_elapsed_seconds=result.get('generation_elapsed_seconds'), finished_at=time.time())
            save(record)
            print(json.dumps({k:record[k] for k in ['status','task_id','actual_provider_id','actual_model','size','generation_elapsed_seconds']}, ensure_ascii=False), flush=True)
            return
        if state not in ('queued', 'running'):
            record['error'] = task.get('error') or '生成失败或状态未知'
            save(record)
            raise RuntimeError('生成未成功，详细错误已保存在本地记录，不自动重试')
        time.sleep(3)
    raise TimeoutError('等待超时，保留任务ID；只恢复查询，不重复提交')


if __name__ == '__main__':
    main()
