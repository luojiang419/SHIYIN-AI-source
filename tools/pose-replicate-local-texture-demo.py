"""Case-only Nano Banana Pro crop edit to test whether the model can reproduce twill."""
from __future__ import annotations

import asyncio
import contextlib
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import time

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / '本地资料/产出/分析报告/一键复刻裤装面料-20260917'
MODE = os.environ.get('POSE_TEXTURE_TEST_MODE', 'crop')
OUT = Path(os.environ.get('POSE_TEXTURE_TEST_OUT') or BASE / ('local-full-4k' if MODE == 'full' else 'local-texture-2k'))
INSTALLED = Path('D:/Program Files/SHIYIN AI/data')
sys.path.insert(0, str(ROOT))


def save(name, data):
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')


async def generate(app):
    refs = []
    for name in ('generated-crop.png', 'fabric-crop.png'):
        uploaded = await app.upload_ai_reference(files=[
            app.UploadFile(filename=name, file=io.BytesIO((OUT / name).read_bytes()))
        ])
        refs.append(app.AIReference(**uploaded['files'][0]))
    prompt = (OUT / 'prompt.txt').read_text(encoding='utf-8')
    payload = app.OnlineImageRequest(
        prompt=prompt, operation='pose_replicate_texture_test', provider_id='shiying',
        model='gemini-3-pro-image-preview',
        size='2304x4096' if MODE == 'pants' else ('3072x4096' if MODE == 'full' else '2048x2048'),
        quality='high', n=1,
        reference_images=refs, auto_optimize_prompt=False,
        prompt_context={'method': 'case-only local texture test'},
    )
    save('request-audit.json', payload.model_dump())
    submission = await app.create_canvas_image_task(payload)
    save('submission.json', submission)
    task_id = submission['task_id']
    deadline = time.monotonic() + 1200
    while time.monotonic() < deadline:
        task = app.CANVAS_TASKS[task_id]
        save('task.json', {k: v for k, v in task.items() if not k.startswith('_')})
        if task['status'] in {'succeeded', 'failed'}:
            break
        await asyncio.sleep(2)
    else:
        raise TimeoutError('generation_timeout_do_not_resubmit')
    if task['status'] != 'succeeded':
        raise RuntimeError('generation_failed')
    source = app.output_file_from_url(task['result']['images'][0])
    with Image.open(source) as image:
        image.save(OUT / 'result.png')
        size = list(image.size)
    save('report.json', {'status': 'succeeded', 'task_id': task_id,
                         'result_dimensions': size,
                         'generation_seconds': round(task['updated_at'] - task['created_at'], 2)})


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    if (OUT / 'submission.json').exists():
        raise RuntimeError('existing_attempt_retained_do_not_duplicate')
    with Image.open(BASE / 'short-crop-4k/result.png') as image:
        source = image if MODE == 'full' else image.crop(
            (800, 750, 2800, 4300) if MODE == 'pants' else (1100, 2300, 1800, 3000)
        )
        source.save(OUT / 'generated-crop.png')
    fabric_source = Path(os.environ.get('POSE_TEXTURE_TEST_FABRIC') or BASE / '织纹局部.png')
    with Image.open(fabric_source) as image:
        image.save(OUT / 'fabric-crop.png')
    crop_prompt = (
        '请对图1做高保真局部材质修复，输出同一块裤腿的正方形近景照片。'
        '图1的裤腿外轮廓、缝线位置、褶皱、受光、暗部和棕色中间调保持原样。'
        '唯一修改是把图1平滑模糊的裤身表面重绘成图2实际可见的细密斜纹梭织布。'
        '图2展示真实布料的斜向交织线、线距、粗细和连续方向；将这种微观组织以相同的实际尺度铺在图1整块可见布面，'
        '让纹理随裤腿表面轻微弯曲，并在缝线边界自然结束。不是贴入图2的接缝或复制其裁切。'
        '不能只修改整体棕色、添加噪点、锐化光滑表面或变成绒面。'
        '不要改变构图，也不要生成对照图、文字、边框或放大镜。')
    full_prompt = (
        '请精修图1这张完整的街拍照片，输出同画幅的单张完整照片。人物、头发、皮肤、白上衣、手袋、鞋、'
        '背景、光照、相机、姿势以及棕色裤子的腰头、双扣、皮标、后袋、接缝、裤腿轮廓与褶皱保持图1原样。'
        '只对棕色裤子的布面做精细材质重绘。图2是同一条裤子的真实近景：它展示密集、连续、微细的斜向梭织线。'
        '将图2真实可见的织线粗细、间距和方向迁移到图1棕色裤子的整片裤腿、臀部和后袋布面；'
        '纹路随衣片局部方向和褶皱弯曲，在缝线和裤边终止。只迁移图2的布面组织，不复制其接缝布局、'
        '裁切或背景。保留图1的棕色中间调和原照片光影，不以噪点、锐化、绒面或模糊替代织线。'
        '成片仍是原来的整身街拍，不裁成面料特写，不输出拼图或文字。')
    prompt_file = os.environ.get('POSE_TEXTURE_TEST_PROMPT')
    (OUT / 'prompt.txt').write_text(
        Path(prompt_file).read_text(encoding='utf-8') if prompt_file else
        (full_prompt if MODE == 'full' else crop_prompt), encoding='utf-8')
    runtime = ROOT / '.codex-artifacts/pose-fabric-local-texture'
    os.environ.update(CANVAS_DATA_DIR=str(runtime / 'data'), CANVAS_PORTABLE_ROOT=str(runtime),
                      CANVAS_APP_ROOT=str(ROOT), CANVAS_DWPOSE_AUTO_DOWNLOAD='0',
                      CANVAS_DEPTH_AUTO_DOWNLOAD='0')
    from canvas_core.secrets import DpapiProtector
    key_name = 'API_PROVIDER_SHIYING_KEY'
    with sqlite3.connect((INSTALLED / 'database/canvas.db').as_uri() + '?mode=ro', uri=True) as db:
        provider = json.loads(db.execute('SELECT payload_json FROM providers WHERE id=?', ('shiying',)).fetchone()[0])
        secret = db.execute('SELECT encrypted_value FROM secret_values WHERE key=?', (key_name,)).fetchone()
        if not secret:
            raise RuntimeError('saved_provider_credential_missing')
        os.environ[key_name] = DpapiProtector().unprotect(bytes(secret[0]))
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            import main as app
            app.ADMIN_DATABASE.save_providers([provider])
            asyncio.run(generate(app))
    finally:
        os.environ.pop(key_name, None)
    print((OUT / 'report.json').read_text(encoding='utf-8'))


if __name__ == '__main__':
    main()
