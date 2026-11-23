"""角色设定设计器：只读安装版 API 配置的本机独立演示。"""
from __future__ import annotations

import argparse
import asyncio
import base64
import contextlib
import hashlib
import importlib
import io
import json
import logging
import os
from pathlib import Path
import re
import shutil
import sqlite3
import sys
import time
import types
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageDraw
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
SOURCE = ROOT / '本地资料/研究素材/H3-Character-Sheet-Designer'
OUT = ROOT / '本地资料/产出/验证输出/角色设定设计器演示-20261102'
INSTALLED = Path('D:/Program Files/SHIYIN AI')
RUNTIME = ROOT / '.codex-tmp/character-sheet-lab'
sys.path.insert(0, str(ROOT))

VIEW_NAMES = dict(zip(
    ('face_front', 'face_left', 'face_right', 'face_3q_left', 'face_3q_right', 'face_back',
     'body_front', 'body_left', 'body_back', 'clothing_front', 'clothing_back', 'hands', 'feet'),
    ('正面肖像', '左侧肖像', '右侧肖像', '左前45°', '右前45°', '后脑肖像',
     '正面全身', '左侧全身', '背面全身', '服装正面', '服装背面', '双手细节', '鞋履细节')))
ENGINE = None
UPSTREAM = None
SECRET_VALUES: list[str] = []
JOBS: dict[str, dict] = {}
GENERATION_LOCK = asyncio.Lock()


class Quiet:
    def write(self, value):
        return len(value)

    def flush(self):
        pass


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(path)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def upstream():
    global UPSTREAM
    if UPSTREAM:
        return UPSTREAM
    package_path = SOURCE / 'h3_character_sheet'
    if not package_path.is_dir():
        raise HTTPException(503, '未找到拉取的上游源码，请按 README 的命令克隆项目。')
    # 仅加载纯编译模块，不执行注册 ComfyUI 节点的 __init__，无需 torch 或本地 H3 权重。
    package = types.ModuleType('character_sheet_upstream')
    package.__path__ = [str(package_path)]
    sys.modules[package.__name__] = package
    compiler = importlib.import_module('character_sheet_upstream.reference_v13_compiler')
    state = importlib.import_module('character_sheet_upstream.state_13')
    catalog = importlib.import_module('character_sheet_upstream.view_catalog_13')
    styles = importlib.import_module('character_sheet_upstream.reference_compiler').STYLE_PROMPTS
    UPSTREAM = (compiler.compile_reference_v13_state, state.DEFAULT_STATE, catalog.PRESETS, styles)
    return UPSTREAM


def engine():
    global ENGINE
    if ENGINE:
        return ENGINE
    RUNTIME.mkdir(parents=True, exist_ok=True)
    os.environ.update(CANVAS_DATA_DIR=str(RUNTIME / 'data'), CANVAS_PORTABLE_ROOT=str(RUNTIME),
                      CANVAS_APP_ROOT=str(ROOT), CANVAS_DWPOSE_AUTO_DOWNLOAD='0', CANVAS_DEPTH_AUTO_DOWNLOAD='0')
    from canvas_core.secrets import DpapiProtector
    database = INSTALLED / 'data/database/canvas.db'
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db:
        providers = [json.loads(row[0]) for row in db.execute('SELECT payload_json FROM providers ORDER BY sort_order,id')]
        providers = [p for p in providers if p.get('id') == 'shiying' and p.get('enabled')]
        if not providers:
            raise RuntimeError('安装版未启用 shiying 图片 API')
        for provider in providers:
            name = 'API_PROVIDER_' + provider['id'].upper().replace('-', '_') + '_KEY'
            saved = db.execute('SELECT encrypted_value FROM secret_values WHERE key=?', (name,)).fetchone()
            if saved:
                value = DpapiProtector().unprotect(bytes(saved[0]))
                SECRET_VALUES.append(value)
                os.environ[name] = value
    logging.disable(logging.CRITICAL)
    with contextlib.redirect_stdout(Quiet()), contextlib.redirect_stderr(Quiet()):
        import main as product
        product.ADMIN_DATABASE.save_providers(providers)
    ENGINE = product
    return product


class SheetRequest(BaseModel):
    views: list[str] = Field(default_factory=lambda: ['face_front', 'face_left', 'body_front', 'body_left', 'body_back'])
    style: str = 'none'
    use_layout: bool = False
    part_prompts: dict[str, str] = Field(default_factory=dict)
    hand_state: str = 'reference'
    footwear_state: str = 'reference'
    clothing_type: str = 'reference'
    references: list[dict[str, str]] = Field(default_factory=list, max_length=4)
    model: str = 'gemini-3-pro-image-preview'
    resolution: str = Field(default='2k', pattern='^(1k|2k)$')
    request_id: str = Field(default_factory=lambda: uuid.uuid4().hex, pattern='^[a-f0-9]{32}$')


def decode_reference(url):
    if url.startswith('/files/'):
        path = (OUT / url.removeprefix('/files/')).resolve()
        if not path.is_relative_to(OUT.resolve()) or path.suffix.lower() not in {'.png', '.jpg', '.jpeg', '.webp'}:
            raise ValueError('参考图片路径无效')
        raw = path.read_bytes()
    elif url.startswith('data:image/') and ';base64,' in url:
        raw = base64.b64decode(url.split(';base64,', 1)[1], validate=True)
    else:
        raise ValueError('请上传本地图片或选择演示角色')
    if len(raw) > 12 * 1024 * 1024:
        raise ValueError('单张参考图上限为 12 MiB')
    with Image.open(io.BytesIO(raw)) as image:
        if image.width * image.height > 25_000_000:
            raise ValueError('参考图像素过大，请先缩小')
        image.load()
        return image.convert('RGB')


def compile_sheet(payload):
    compile_state, default, _, _ = upstream()
    extras = payload.references[1:]
    state = {**default, 'views': payload.views, 'part_prompts': payload.part_prompts,
             'hand_state': payload.hand_state, 'footwear_state': payload.footwear_state,
             'clothing_type': payload.clothing_type, 'clothing_mode': 'garment',
             'reference_roles': {f'reference_image_{i}': extras[i - 1].get('role', 'same_character')
                                 if i <= len(extras) else 'same_character' for i in range(1, 4)}}
    try:
        compiled = compile_state(json.dumps(state), use_layout_image=payload.use_layout, style=payload.style,
                                 reference_presence={f'reference_image_{i}': i <= len(extras) for i in range(1, 4)})
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    prompt = re.sub(r'<Picture (\d+)>', r'Reference image \1', compiled['prompt']).replace('<Subject 1>', 'the same character')
    # 原生 H3 包含静止视频/首帧描述，静态图片 API 不需要这层时序包装。
    prompt = re.sub(r'^\[Shot 1\] The completed image is present.*$', '', prompt, flags=re.MULTILINE)
    prompt = prompt.replace('(appears in [Shot 1])', '(in this reference sheet)')
    if payload.style == 'none':
        render_contract = ('RENDERING MEDIUM IS LOCKED TO REFERENCE IMAGE 1. If it is a photograph, every panel must '
                           'remain a photorealistic studio photograph of that exact person, with natural skin pores, '
                           'real fabric fibers and photographic light. A character reference sheet is a layout, not '
                           'an illustration style. Never convert a photograph to anime, a drawing or painted concept art. '
                           'If it is an illustration or CG, retain that exact original medium instead. ')
    elif payload.style == 'photo':
        render_contract = ('Every panel MUST be a photorealistic studio photograph, preserving exact reference facial '
                           'identity, real skin texture, fabric weave and material response. No illustration or toon rendering. ')
    else:
        render_contract = f'Use the selected rendering medium consistently: {payload.style}. '
    render_contract += ('Keep the exact visible garment construction, pocket count and placement, jacket length, '
                        'sleeve length, boot shaft height and trouser hem from the primary reference unless a dedicated '
                        'part reference or explicit part directive overrides that part. Do not redesign the outfit. ')
    prompt = 'STATIC IMAGE EDITING CONTRACT: ' + render_contract + '\n\n' + prompt
    prompt += ('\nGenerate ONE static character reference sheet, not a video or storyboard. '
               'Plain white background, no captions, typography, panel borders or decorative graphics. '
               'Use the exact normalized panel rectangles below. Do not add, omit or duplicate panels. '
               'Keep all character details consistent across views. ')
    if payload.use_layout:
        prompt += ('The layout reference contains ONLY a neutral geometric placement guide, not identity or anatomy. '
                   'Replace all schematic figures with the reference character. Do not copy guide lines, letters or boxes. ')
    prompt += '\nPANEL RECTANGLES (x, y, width, height normalized to the whole sheet):\n' + json.dumps(
        [{'view': p['id'], 'rect': p['rect']} for p in compiled['semantic_layout']['panels']])
    prompt += '\nFINAL RENDER CHECK: ' + render_contract
    ratio = compiled['width'] / compiled['height']
    # 使用 API 支持的画幅，同时对齐编译器的视图排列；两套尺寸均保留，方便复核裁切。
    ratios = [(1, 1), (4, 3), (3, 4), (3, 2), (2, 3), (16, 9), (9, 16), (21, 9)]
    rw, rh = min(ratios, key=lambda pair: abs(pair[0] / pair[1] - ratio))
    longest = 2048 if payload.resolution == '2k' else 1024
    width, height = (longest, round(longest * rh / rw)) if rw >= rh else (round(longest * rw / rh), longest)
    return {'prompt': prompt, 'upstream_prompt': compiled['prompt'], 'layout': compiled['semantic_layout'],
            'reference_plan': compiled['reference_plan'], 'state': compiled['state'],
            'width': compiled['width'], 'height': compiled['height'], 'api_size': f'{width}x{height}',
            'aspect_ratio': f'{rw}:{rh}', 'guide_enabled': payload.use_layout}


def render_guide(compiled):
    """独立绘制布局提示；不读取上游未授权 artwork。"""
    width, height = map(int, compiled['layout']['canvas'])
    image = Image.new('RGB', (width, height), 'white')
    draw = ImageDraw.Draw(image)
    for panel in compiled['layout']['panels']:
        x, y, w, h = panel['rect']
        x, y, w, h = x * width, y * height, w * width, h * height
        draw.rectangle((x, y, x + w - 1, y + h - 1), outline='#dadce1', width=2)
        cx, top = x + w / 2, y + h * .08
        if panel['id'].startswith('body_'):
            radius = min(w * .14, h * .07)
            draw.ellipse((cx-radius, top, cx+radius, top+radius*2), fill='#e1e4ea')
            shoulder, hip, bottom = top + radius*2.4, y+h*.52, y+h*.94
            stroke = max(4, int(w*.13))
            draw.line((cx, shoulder, cx, hip), fill='#e1e4ea', width=stroke*2)
            for direction in (-1, 1):
                draw.line((cx, shoulder, cx+direction*w*.27, y+h*.56), fill='#e1e4ea', width=stroke)
                draw.line((cx, hip, cx+direction*w*.15, bottom), fill='#e1e4ea', width=stroke)
        elif panel['id'].startswith('face_'):
            draw.ellipse((x+w*.24, y+h*.08, x+w*.76, y+h*.63), fill='#e1e4ea')
            draw.rounded_rectangle((x+w*.12, y+h*.67, x+w*.88, y+h*.93), radius=20, fill='#e1e4ea')
        else:
            for side in (.16, .56):
                draw.rounded_rectangle((x+w*side, y+h*.2, x+w*(side+.28), y+h*.8), radius=16, fill='#e1e4ea')
    return image


def public_job(job):
    return {key: value for key, value in job.items() if not key.startswith('_')}


def save_job(job):
    write_json(OUT / job['id'] / 'result.json', public_job(job))


def safe_error(exc):
    message = str(getattr(exc, 'detail', '') or str(exc))
    for value in SECRET_VALUES:
        if value:
            message = message.replace(value, '[redacted]')
    return re.sub(r'https?://\S+|data:image/\S+|sk-[\w-]+', '[redacted]', message)[:500]


async def generate(job, payload=None):
    async with GENERATION_LOCK:
        started = time.perf_counter()
        job.update(status='running', stage='正在请求图片 API')
        save_job(job)
        try:
            product = engine()
            folder = OUT / job['id']
            references = []
            if payload:
                compiled = compile_sheet(payload)
                job.update(compiled=compiled, views=payload.views)
                sources = {f'reference_image_{i}': value for i, value in enumerate(payload.references[1:], 1)}
                sources['character_image'] = payload.references[0]
                for ref in compiled['reference_plan']:
                    key = ref['source']
                    image = render_guide(compiled) if key == 'layout_image' else decode_reference(sources[key]['url'])
                    file = folder / f'{key}.png'
                    image.save(file)
                    # 通用 reference 角色避免生图适配器附加服装替换等其他工作流语义；角色由编译提示词统一定义。
                    references.append({'url': 'data:image/png;base64,' + base64.b64encode(file.read_bytes()).decode(),
                                       'kind': 'image', 'role': 'reference', 'label': f'Reference image {ref["picture_number"]}: {ref["role"]}'})
                prompt, size = compiled['prompt'], compiled['api_size']
            else:
                prompt, size = SAMPLE_PROMPT, '1365x2048'
            request_record = {'provider': 'shiying', 'model': job['model'], 'size': size, 'count': 1, 'prompt': prompt,
                              'use_layout': bool(payload and payload.use_layout), 'style': payload.style if payload else 'photo',
                              'references': [{'file': p.name, 'sha256': digest(p)} for p in sorted(folder.glob('*.png'))],
                              'upstream': 'abdd8c5', 'adapter': 'main.execute_ai_image_batch'}
            write_json(folder / 'request.json', request_record)
            with contextlib.redirect_stdout(Quiet()), contextlib.redirect_stderr(Quiet()):
                batch = await asyncio.wait_for(product.execute_ai_image_batch(
                    prompt=prompt, provider_id='shiying', model=job['model'], size=size, quality='high',
                    references=references, count=1, prefix='character_sheet_demo_',
                    allow_edit_endpoint_fallback=False, semantic_mask=False), timeout=600)
            images = batch.get('images') or []
            if len(images) != 1:
                raise ValueError('API 未返回单张图片')
            source = product.output_file_from_url(images[0])
            if not source or not Path(source).is_file():
                raise ValueError('API 图片文件未保存')
            result = folder / 'sheet.png'
            shutil.copy2(source, result)
            with Image.open(result) as image:
                image.load()
                job['dimensions'] = list(image.size)
                crops = []
                if payload:
                    for panel in compiled['layout']['panels']:
                        x, y, w, h = panel['rect']
                        box = (round(x*image.width), round(y*image.height), round((x+w)*image.width), round((y+h)*image.height))
                        image.crop(box).save(folder / f'{panel["id"]}.png')
                        crops.append({'id': panel['id'], 'name': VIEW_NAMES[panel['id']], 'url': f'/files/{job["id"]}/{panel["id"]}.png'})
                job['crops'] = crops
            job.update(status='succeeded', stage='生成完成 · 请检查视角和身份一致性',
                       url=f'/files/{job["id"]}/sheet.png', sha256=digest(result))
            if not payload:
                shutil.copy2(result, OUT / 'sample-character.png')
        except Exception as exc:
            job.update(status='failed', stage='生成失败', error=safe_error(exc), error_type=type(exc).__name__)
        finally:
            job['elapsed_s'] = round(time.perf_counter() - started, 2)
            save_job(job)
            if job['status'] == 'succeeded':
                write_json(OUT / 'latest.json', public_job(job))


SAMPLE_PROMPT = '''Create one original fictional adult East Asian female field researcher, age 28, realistic cinematic character design. Single full-length front view, standing relaxed, arms a little away from the body, entire head and feet visible with margins. Distinctive short straight black bob tucked behind one ear, warm brown eyes, subtle freckles, calm face. Muted sage-green utility jacket with a small square mustard fabric patch on the left upper sleeve, cream crew-neck T-shirt, charcoal straight cargo trousers, brown leather lace-up ankle boots. No bag, jewelry, weapon or hat. Neutral soft studio lighting, seamless pure white background. Photorealistic natural skin and consistent practical garment construction. One person only, no typography, no collage. This is a wholly fictional film character.'''

app = FastAPI(title='角色设定设计器 · 集成前演示', docs_url=None, redoc_url=None)


@app.middleware('http')
async def local_only(request: Request, call_next):
    if request.method != 'GET':
        origin = request.headers.get('origin')
        if origin and origin != str(request.base_url).rstrip('/'):
            from fastapi.responses import JSONResponse
            return JSONResponse({'detail': '仅允许本机同源请求'}, status_code=403)
        if int(request.headers.get('content-length', '0')) > 48 * 1024 * 1024:
            from fastapi.responses import JSONResponse
            return JSONResponse({'detail': '请求过大'}, status_code=413)
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


@app.get('/api/config')
def config():
    _, default, presets, styles = upstream()
    product = engine()
    provider = product.get_api_provider('shiying')
    return {'views': VIEW_NAMES, 'presets': presets, 'styles': list(styles), 'default': default,
            'provider': 'shiying', 'models': provider.get('image_models', []), 'upstream': 'abdd8c5',
            'sample': '/files/sample-character.png' if (OUT / 'sample-character.png').is_file() else None}


@app.post('/api/compile')
def compile_api(payload: SheetRequest):
    return compile_sheet(payload)


@app.post('/api/generate')
async def generate_api(payload: SheetRequest):
    if not payload.references:
        raise HTTPException(422, '请先上传主角色参考图')
    compiled = compile_sheet(payload)
    for ref in payload.references:
        try:
            decode_reference(ref.get('url', ''))
        except (ValueError, OSError) as exc:
            raise HTTPException(422, str(exc)) from exc
    return await enqueue(payload.request_id, payload.model, payload, compiled)


async def enqueue(identifier, model, payload=None, compiled=None):
    product = engine()
    if model not in product.get_api_provider('shiying').get('image_models', []):
        raise HTTPException(422, '模型未在安装版图片 API 中配置')
    fingerprint = hashlib.sha256(json.dumps(payload.model_dump() if payload else {'sample': True, 'model': model}, sort_keys=True).encode()).hexdigest()
    saved_path = OUT / identifier / 'result.json'
    if identifier not in JOBS and saved_path.is_file():
        JOBS[identifier] = json.loads(saved_path.read_text(encoding='utf-8'))
        if JOBS[identifier]['status'] in ('queued', 'running'):
            JOBS[identifier].update(status='interrupted', stage='服务重启，未自动重提付费生成')
    if identifier in JOBS:
        if JOBS[identifier]['fingerprint'] != fingerprint:
            raise HTTPException(409, '请求编号与已有参数不一致')
        return public_job(JOBS[identifier])
    if any(job['status'] in ('queued', 'running') for job in JOBS.values()):
        raise HTTPException(409, '已有生成任务，请等待完成')
    job = {'id': identifier, 'status': 'queued', 'model': model, 'provider': 'shiying',
           'created_at': time.strftime('%Y-%m-%d %H:%M:%S'), 'fingerprint': fingerprint,
           'stage': '已排队', 'kind': 'sheet' if payload else 'sample'}
    if compiled:
        job['compiled'] = compiled
    JOBS[identifier] = job
    save_job(job)
    asyncio.create_task(generate(job, payload))
    return public_job(job)


@app.post('/api/sample')
async def sample_api():
    return await enqueue('00000000000000000000000000000001', 'gemini-3-pro-image-preview')


@app.get('/api/jobs/{identifier}')
def job_api(identifier: str):
    if not re.fullmatch('[a-f0-9]{32}', identifier):
        raise HTTPException(404)
    if identifier in JOBS:
        return public_job(JOBS[identifier])
    path = OUT / identifier / 'result.json'
    if path.is_file():
        job = json.loads(path.read_text(encoding='utf-8'))
        if job['status'] in ('queued', 'running'):
            job.update(status='interrupted', stage='服务重启，未自动重提付费生成')
        return job
    raise HTTPException(404)


@app.get('/api/examples')
def examples():
    cases = []
    for path in sorted(OUT.glob('*/result.json')):
        job = json.loads(path.read_text(encoding='utf-8'))
        if job['status'] == 'succeeded' and job['kind'] == 'sheet':
            cases.append(job)
    return cases


@app.get('/')
def index():
    return FileResponse(HERE / 'index.html')


OUT.mkdir(parents=True, exist_ok=True)
app.mount('/files', StaticFiles(directory=OUT), name='results')
app.mount('/ui', StaticFiles(directory=HERE), name='ui')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8972)
    parser.add_argument('--source', type=Path, default=SOURCE)
    parser.add_argument('--installed', type=Path, default=INSTALLED)
    args = parser.parse_args()
    SOURCE, INSTALLED = args.source.resolve(), args.installed.resolve()
    upstream()
    engine()
    import uvicorn
    print(f'角色设定设计器演示：http://127.0.0.1:{args.port}/', flush=True)
    uvicorn.run(app, host='127.0.0.1', port=args.port, access_log=False)
