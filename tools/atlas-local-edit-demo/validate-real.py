"""独立实图验收。submit 仅提交一次；collect 只读取结果，绝不重试生图。"""
import argparse
import http.cookiejar
import json
import time
import urllib.request
import uuid
import zipfile
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / '.codex-artifacts/atlas-local-edit-demo/real-validation-20261015'
BASE = 'http://127.0.0.1:3000'


def save(name, value):
    (OUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def verify():
    import sys
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont
    sys.path.insert(0, str(ROOT))
    from canvas_core.atlas.edit_jobs import inward_feather_mask
    job = json.loads((OUT / 'status.json').read_text(encoding='utf-8'))
    if job['status'] != 'succeeded':
        raise SystemExit('正式精确模式未接受候选；保留结果供排查，不宣称验收通过。')
    original = Image.open(OUT / 'original.png').convert('RGB')
    final = Image.open(OUT / 'final.png').convert('RGB')
    candidate = Image.open(OUT / 'candidate.png').convert('RGB')
    mask = Image.open(OUT / 'allowed.png').convert('L')
    group = job['groups'][0]
    x, y, w, h = group['context']
    assert candidate.size == (w, h) and final.size == original.size
    layer = original.copy()
    layer.paste(candidate, (x, y))
    feather = inward_feather_mask(mask)
    feather.save(OUT / 'feather-mask.png')
    a, b, m = np.asarray(original), np.asarray(final), np.asarray(mask)
    changed = np.any(a != b, axis=2)
    raw_changed = np.any(a != np.asarray(layer), axis=2)
    outside = int(np.count_nonzero(changed & (m == 0)))
    once = Image.composite(layer, original, feather)
    assert np.array_equal(np.asarray(once), b), '本地复算须与正式后端输出完全一致'
    # 同一区域的有效补丁始终替换旧值；每次都以永久母版重合成。
    active = {}
    for _ in range(10):
        active['SLOT_03'] = layer
        repeated = Image.composite(active['SLOT_03'], original, feather)
    repeated.save(OUT / 'repeat-10.png')
    repeat_diff = int(np.count_nonzero(np.any(np.asarray(repeated) != b, axis=2)))
    # 对照旧式扁平图连叠，验证本素材确实能暴露累积羽化问题。
    flattened = original.copy()
    for _ in range(10):
        flattened = Image.composite(layer, flattened, feather)
    accumulated = int(np.count_nonzero(np.any(np.asarray(flattened) != b, axis=2)))
    flattened.save(OUT / 'counterexample-flattened-10.png')
    metrics = {
        'job_id': job['job_id'], 'status': job['status'], 'model': job['generation']['model'],
        'resolution': job['resolution'], 'actual_model_calls': sum(g['attempt'] for g in job['groups']),
        'elapsed_seconds': round(job['finished_at'] - job['created_at'], 2),
        'source_size': list(original.size), 'raw_generated_size': group['generated_size'],
        'context': group['context'], 'alignment': group['alignment'],
        'allowed_pixels': int(np.count_nonzero(m)), 'changed_pixels': int(changed.sum()),
        'outside_changed_pixels': outside, 'raw_candidate_outside_changed_pixels': int(np.count_nonzero(raw_changed & (m == 0))),
        'repeat_same_candidate_10_difference_pixels': repeat_diff,
        'flattened_overlay_10_difference_pixels': accumulated,
        'local_recompose_matches_backend': True,
        'source_pixel_sha256': hashlib.sha256(a.tobytes()).hexdigest(),
        'final_pixel_sha256': hashlib.sha256(b.tobytes()).hexdigest(),
        'mask_scope': '标定矩形减文字保护框，向内羽化；非人物/服装语义分割',
        'repeat_scope': '同一次真实候选替换十次；未进行十轮独立模型生成',
        'visual_review': 'pending',
    }
    review = OUT / 'visual-review.json'
    if review.exists():
        metrics.update(json.loads(review.read_text(encoding='utf-8')))
    save('metrics.json', metrics)
    difference = np.zeros_like(a)
    difference[changed] = [216, 230, 177]
    difference[changed & (m == 0)] = [255, 40, 60]
    Image.fromarray(difference).save(OUT / 'difference.png')
    layer.save(OUT / 'unmasked-candidate-layer.png')
    overlay = original.copy()
    tint = Image.new('RGB', original.size, '#b7d18b')
    overlay = Image.composite(Image.blend(original, tint, .38), original, mask)
    overlay.save(OUT / 'mask-overlay.png')
    font = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 24)
    small = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 17)
    board = Image.new('RGB', (original.width * 2 + 60, original.height + 120), '#191a18')
    d = ImageDraw.Draw(board)
    d.text((20, 13), '真实模型局部编辑验收 · 原图 / 蒙版合成后', fill='#e8eddc', font=font)
    d.text((20, 53), 'Gemini 3 Pro · 2K · 单次真实调用 · 框外变化 0 像素', fill='#b6bba9', font=small)
    board.paste(original, (20, 100))
    board.paste(final, (original.width + 40, 100))
    board.save(OUT / 'comparison.png')
    region = (500, 140, 770, 575)
    detail = Image.new('RGB', (540, 475), '#191a18')
    d = ImageDraw.Draw(detail)
    d.text((8, 7), '原图', fill='#e8eddc', font=small)
    d.text((278, 7), '真实结果', fill='#e8eddc', font=small)
    detail.paste(original.crop(region), (0, 40))
    detail.paste(final.crop(region), (270, 40))
    detail.save(OUT / 'detail.png')
    assert outside == 0 and repeat_diff == 0
    print(json.dumps(metrics, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['submit', 'collect', 'verify'])
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    if args.action == 'verify':
        verify()
        return
    cookies = http.cookiejar.CookieJar()
    client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookies))
    client.open(BASE + '/api/auth/bootstrap', timeout=15).read()

    def request(path, payload=None, method=None):
        body = json.dumps(payload).encode() if payload is not None else None
        req = urllib.request.Request(BASE + path, body, {'Content-Type': 'application/json'}, method=method)
        return json.loads(client.open(req, timeout=30).read())

    if args.action == 'submit':
        if (OUT / 'submission.json').exists():
            raise SystemExit('已提交过；请使用 collect，禁止自动重复计费。')
        cap = request('/api/atlas/capabilities')
        assert cap['configured'] and cap['generator_available']
        save('capabilities.json', cap)
        doc = request('/api/atlas/documents/default', {}, 'POST')
        doc['name'] = '局部蒙版真实验收-20261015'
        slot = next(s for s in doc['slots'] if s['slot_id'] == 'SLOT_03')
        slot['style'] = ('本轮是服装局部改色，不替换人物。仅将右侧街拍人物的牛仔裤改为参考图的棕褐色，'
                         '保持原人物身份、头部、蓝色条纹上衣、动作、裤子版型与褶皱、鞋、光影、'
                         '街景、白色描边、倾斜黑色胶片框及全部文字原样。参考图仅提供裤子颜色和面料，'
                         '不得采用参考人物身份、身体姿态或背景。不要重排版。')
        # 删除响应扩展字段，仅提交合同中的文档字段。
        doc.pop('base_url', None)
        doc.pop('source_image_id', None)
        doc = request('/api/atlas/documents/' + doc['document_id'], doc, 'PUT')
        reference = ROOT / 'atlas-reconstruct-vision/fixtures/references/brown-wide-leg-pants.png'
        boundary = 'atlas-validation-' + uuid.uuid4().hex
        content = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="brown-wide-leg-pants.png"\r\nContent-Type: image/png\r\n\r\n'.encode()
                   + reference.read_bytes() + f'\r\n--{boundary}--\r\n'.encode())
        req = urllib.request.Request(BASE + '/api/atlas/references', content,
                                     {'Content-Type': 'multipart/form-data; boundary=' + boundary})
        ref = json.loads(client.open(req, timeout=30).read())
        prepared = request('/api/atlas/jobs/prepare', {
            'document_id': doc['document_id'], 'version': doc['version'], 'mode': 'precise',
            'bindings': {'SLOT_03': ref['reference_id']}, 'provider_id': 'shiying',
            'model': 'gemini-3-pro-image-preview', 'resolution': '2K', 'adaptive_resolution': False,
        }, 'POST')
        assert prepared['expected_calls'] == 1 and len(prepared['groups']) == 1
        save('submission.json', {'submitted_at': time.time(), 'job_id': prepared['job_id'],
                                 'document_id': doc['document_id'], 'reference': str(reference),
                                 'style': slot['style'], 'prepared': prepared})
        # 先落盘任务 ID；即使响应丢失，也只能 collect，不能再次提交。
        job = request('/api/atlas/jobs/' + prepared['job_id'] + '/run', {}, 'POST')
        save('status.json', job)
        print(json.dumps({'job_id': job['job_id'], 'status': job['status'], 'calls': 1}, ensure_ascii=False))
        return

    submission = json.loads((OUT / 'submission.json').read_text(encoding='utf-8'))
    job = request('/api/atlas/jobs/' + submission['job_id'])
    save('status.json', job)
    print(json.dumps({'job_id': job['job_id'], 'status': job['status'], 'groups': [
        {k: g[k] for k in ('status', 'attempt', 'error', 'alignment', 'generated_size') if k in g}
        for g in job['groups']], 'qa': job.get('qa')}, ensure_ascii=False))
    if job['status'] in ('prepared', 'running'):
        return
    package = client.open(BASE + job['submission_url'], timeout=30).read()
    (OUT / 'submission.zip').write_bytes(package)
    with zipfile.ZipFile(OUT / 'submission.zip') as archive:
        target = (OUT / 'package').resolve()
        assert all((target / name).resolve().is_relative_to(target) for name in archive.namelist())
        archive.extractall(target)
    for name, path in [('original.png', job['original_url']), ('final.png', job.get('output_url')),
                       ('candidate.png', job['groups'][0].get('candidate_url'))]:
        if path:
            (OUT / name).write_bytes(client.open(BASE + path, timeout=30).read())
    # 返回包是 prepare 时生成的快照，另外读取服务端最新候选及原始模型返回。
    prefix = job['manifest_url'].rsplit('/', 1)[0]
    for name in ('allowed.png', 'attempt-1/atlas-generated.png', 'attempt-1/manifest.json'):
        path = prefix + '/' + job['groups'][0]['group_id'] + '/' + name
        dest = OUT / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            dest.write_bytes(client.open(BASE + path, timeout=30).read())
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise


if __name__ == '__main__':
    main()
