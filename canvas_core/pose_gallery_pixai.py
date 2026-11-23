"""PixAI 三图适配：沿用平台密钥、账号、持久图片任务与作品保存。"""
from __future__ import annotations

import asyncio
import base64
from contextvars import ContextVar
import hashlib
import inspect
import io
import json
from pathlib import Path
import time
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field

ORIGIN = 'https://api.pixai.art'
MODELS = {'2024383379556065549': 'Tsubaki.3', '2050048243034896798': 'Tsubaki.3 Flash'}
CURRENT = ContextVar('pose_gallery_pixai', default=None)


def is_pixai(provider):
    return str(provider.get('base_url') or '').rstrip('/') in (ORIGIN, ORIGIN + '/v1')


def image_bytes(value):
    if not isinstance(value, str) or not value.startswith('data:image/') or ';base64,' not in value:
        raise ValueError('PixAI 参考必须是已保存的有效图片')
    raw = base64.b64decode(value.split(',', 1)[1], validate=True)
    if len(raw) > 50 * 1024 * 1024:
        raise ValueError('参考图片过大')
    try:
        image = Image.open(io.BytesIO(raw))
    except (UnidentifiedImageError, OSError) as exc:
        raise ValueError('参考地址未返回可识别图片，请重新选择或上传') from exc
    with image:
        image.load()
        image = image.convert('RGB')
        image.thumbnail((3999, 3999))
        output = io.BytesIO()
        image.save(output, 'PNG')
    raw = output.getvalue()
    if len(raw) > 10 * 1024 * 1024:
        raise ValueError('PixAI 每张参考处理后须不超过 10 MiB')
    return raw


def task_payload(model, prompt, media, ratio='3:4', size='1k', mode='default', seed=None, negative=''):
    if model not in MODELS or len(media) != 3 or any(not x for x in media):
        raise ValueError('PixAI 仅支持 Tsubaki.3 / Flash，按人物、服装、姿势顺序提供三张参考')
    if not 1 <= len(prompt.strip()) <= 10000:
        raise ValueError('PixAI 提示词须为 1～10000 字符')
    if ratio not in ('1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2') or size not in ('1k', '2k'):
        raise ValueError('PixAI 请选择预设画幅和 1K / 2K 分辨率')
    if mode not in ('default', 'ultra') or model == '2050048243034896798' and mode != 'default':
        raise ValueError('Flash 只支持默认模式；Tsubaki.3 可选择 ultra')
    if seed is not None and (type(seed) is not int or not 0 <= seed <= 2**53 - 1):
        raise ValueError('PixAI seed 须为非负安全整数')
    if not isinstance(negative, str) or len(negative) > 4096:
        raise ValueError('PixAI 负向提示词不能超过4096字')
    return {'modelVersionId': model, 'prompt': prompt, 'contextImages': media,
            'aspectRatio': ratio, 'size': size, 'batchSize': 1, 'promptHelper': 'disable',
            **({'negativePrompt': negative} if model == '2024383379556065549' else {}),
            **({'mode': mode} if mode != 'default' else {}), **({'seed': seed} if seed is not None else {})}


def write_record(path, record):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(record, ensure_ascii=False), encoding='utf-8')
    temporary.replace(path)


async def run_generation(ctx, provider, model, prompt, refs, context):
    path, options = context
    def payload(media):
        return task_payload(model, prompt, media, options.get('ratio', '3:4'), options.get('resolution', '1k'),
                            options.get('mode', 'default'), options.get('seed'), options.get('negative', ''))
    payload(['validate'] * 3)
    try:
        record = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        record = {}
    if record.get('status') == 'submitting' and not record.get('remote_id'):
        raise HTTPException(409, 'PixAI 提交结果未知，请先在 PixAI 核对；取得任务编号后可恢复原任务，勿重复生成')
    key = ctx['provider_env_key_value'](provider['id'])
    if not key:
        raise HTTPException(400, '请在 API 设置中为 PixAI 配置密钥')
    async with httpx.AsyncClient(timeout=60, follow_redirects=False, headers={'Authorization': 'Bearer ' + key.removeprefix('Bearer ').strip()}) as client:
        if not record.get('remote_id'):
            # 上传可以重试；创建计费任务只发送一次，发送前先落盘未知提交状态。
            media = []
            for ref in refs:
                value = await asyncio.to_thread(ctx['reference_to_data_url'], ref)
                raw = await asyncio.to_thread(image_bytes, value)
                response = await client.post(ORIGIN + '/v1/media/upload', content=raw, headers={'Content-Type': 'image/png'})
                response.raise_for_status()
                identity = response.json().get('id')
                if not isinstance(identity, str) or not identity:
                    raise HTTPException(502, 'PixAI 上传未返回媒体编号，未提交生成')
                media.append(identity)
            body = payload(media)
            record = {'status': 'submitting', 'submitted_at': time.time(), 'model': model}
            write_record(path, record)
            try:
                response = await client.post(ORIGIN + '/v2/image/create', json=body)
                if response.status_code in (400, 401, 403, 404, 413, 422, 429):
                    record['status'] = 'rejected'
                    write_record(path, record)
                response.raise_for_status()
                identity = response.json().get('id')
                if not isinstance(identity, str) or not identity:
                    raise ValueError('PixAI 未返回任务编号')
                record.update(remote_id=identity, status='running')
                write_record(path, record)
            except Exception as exc:
                if record['status'] == 'submitting':
                    raise HTTPException(409, 'PixAI 提交结果未知，请先核对云端任务，勿重复生成') from exc
                raise
        deadline, delay = time.monotonic() + 600, 2
        while time.monotonic() < deadline:
            response = await client.get(ORIGIN + '/v1/task/' + record['remote_id'])
            if response.status_code == 429 or response.status_code >= 500 or (response.status_code == 404 and time.time() - record['submitted_at'] < 60):
                await asyncio.sleep(delay)
                delay = min(30, delay * 2)
                continue
            response.raise_for_status()
            task = response.json()
            if task.get('status') in ('failed', 'cancelled'):
                raise HTTPException(502, 'PixAI 云端任务已停止：' + record['remote_id'])
            if task.get('status') == 'completed':
                outputs = task.get('outputs') or {}
                addresses = outputs.get('mediaUrls') or []
                if not addresses and outputs.get('mediaIds'):
                    response = await client.get(ORIGIN + '/v1/media/' + str(outputs['mediaIds'][0]))
                    response.raise_for_status()
                    addresses = [v['url'] for v in response.json().get('urls', []) if v.get('variant') == 'PUBLIC']
                if not addresses or urlsplit(addresses[0]).scheme != 'https':
                    raise HTTPException(502, 'PixAI 结果地址无效，任务记录已保留')
                # 下载 CDN 图片使用独立无凭据连接；保存失败后仍能按原 remote_id 恢复。
                async with httpx.AsyncClient(timeout=60, follow_redirects=True) as download:
                    async with download.stream('GET', addresses[0]) as response:
                        response.raise_for_status()
                        chunks, length = [], 0
                        async for chunk in response.aiter_bytes():
                            length += len(chunk)
                            if length > 64 * 1024 * 1024:
                                raise HTTPException(502, 'PixAI 结果超过大小限制')
                            chunks.append(chunk)
                raw = b''.join(chunks)
                with Image.open(io.BytesIO(raw)) as image:
                    image.verify()
                result = base64.b64encode(raw).decode('ascii')
                return {'type': 'b64', 'value': result}, {'data': [{'b64_json': result}], 'id': record['remote_id']}
            await asyncio.sleep(2)
    raise HTTPException(504, 'PixAI 仍在执行，任务记录已保留，可恢复查询')


class RecoverRequest(BaseModel):
    task_id: str = Field(pattern=r'^online_img_[a-f0-9]{32}$')
    remote_id: str = Field(default='', pattern=r'^\d{0,30}$')


def register_pixai(app, ctx):
    original_build, original_generate = ctx['build_online_image_result'], ctx['generate_ai_image']
    original_runtime = ctx['runtime_api_provider']
    signature = inspect.signature(original_generate)

    def runtime(provider):
        item = original_runtime(provider)
        if is_pixai(provider):
            item['image_service'] = 'pixai'
        return item

    ctx['runtime_api_provider'] = runtime

    def record_path(payload):
        identity = str(payload.prompt_context.get('pose_gallery_request_id') or '')
        if not identity:
            raise HTTPException(400, 'PixAI 请从角色合成工作台提交，以便可靠恢复任务')
        digest = hashlib.sha256((str(ctx['current_account_id']()) + ':' + identity).encode()).hexdigest()
        return Path(ctx['APP_PATHS'].data_root) / 'reference-gallery/pixai-tasks' / (digest + '.json')

    async def build(payload):
        selection = ctx['resolve_image_generation_selection'](payload.provider_id, payload.model)
        if not is_pixai(selection['provider']):
            return await original_build(payload)
        if payload.n != 1 or len(payload.reference_images) != 3 or [r.role for r in payload.reference_images] != ['subject', 'full_garment', 'pose']:
            raise HTTPException(422, 'PixAI 需人物、服装、姿势各一张，不支持补充参考或批量生成')
        options = payload.prompt_context.get('pose_gallery_options') or {}
        if options.get('ratio', '3:4') not in ('1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2') or options.get('resolution', '1k') not in ('1k', '2k'):
            raise HTTPException(422, 'PixAI 请选择预设画幅和 1K / 2K 分辨率')
        token = CURRENT.set((record_path(payload), options))
        try:
            return await original_build(payload)
        finally:
            CURRENT.reset(token)

    async def generate(*args, **kwargs):
        values = signature.bind(*args, **kwargs)
        values.apply_defaults()
        data = values.arguments
        provider = ctx['get_api_provider'](data['provider_id'], kind='image')
        if not is_pixai(provider):
            return await original_generate(*args, **kwargs)
        if not CURRENT.get():
            raise HTTPException(400, 'PixAI 请使用角色合成工作台')
        return await run_generation(ctx, provider, data['model'], data['prompt'], data['reference_images'], CURRENT.get())

    ctx['build_online_image_result'], ctx['generate_ai_image'] = build, generate

    @app.post('/api/pose-gallery/pixai-recover')
    async def recover(payload: RecoverRequest):
        ctx['ensure_online_image_task_loaded'](payload.task_id)
        with ctx['ONLINE_IMAGE_TASK_LOCK']:
            task = ctx['ONLINE_IMAGE_TASKS'].get(payload.task_id)
            if not task or task.get('_account_id') != ctx['current_account_id']():
                raise HTTPException(404, '任务不存在')
            if task['status'] in ('queued', 'running', 'succeeded'):
                return ctx['public_online_image_task'](task)
            request = ctx['OnlineImageRequest'].model_validate(task['request'])
            selection = ctx['resolve_image_generation_selection'](request.provider_id, request.model)
            if not is_pixai(selection['provider']):
                raise HTTPException(400, '该任务不是 PixAI 任务')
            path = record_path(request)
            record = json.loads(path.read_text(encoding='utf-8')) if path.is_file() else {}
            if payload.remote_id:
                record.update(remote_id=payload.remote_id, submitted_at=record.get('submitted_at', time.time()), status='running')
                write_record(path, record)
            if not record.get('remote_id'):
                raise HTTPException(409, '尚无云端任务编号，请先核对 PixAI 后输入编号恢复')
            ctx['update_online_image_task'](payload.task_id, {'status': 'queued', 'error': ''})
        asyncio.create_task(ctx['run_online_image_task'](payload.task_id, request))
        return ctx['public_online_image_task'](task)
