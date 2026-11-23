"""发现 OpenAI 图片工作流能力，保留配置并精确传递调用级参数。"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import time

import httpx
from fastapi import HTTPException

_catalogs = {}
PARAMETERS = {'steps', 'seed', 'cfg', 'sampler_name', 'scheduler', 'denoise', 'transparent', 'optimize_prompt', 'advanced'}


def cache_key(provider, key):
    return (provider['id'], provider.get('base_url', ''), hashlib.sha256(key.encode()).hexdigest())


def enriched(provider, key):
    cached = _catalogs.get(cache_key(provider, key))
    if not cached:
        return provider
    result = copy.deepcopy(provider)
    details = copy.deepcopy(cached['models'])
    workflows = [m for m in details if m['id'].startswith('workflow:')]
    if workflows:
        # 具体工作流优先；旧家族标识仍可手动选择。配置文件保持原样。
        workflows.sort(key=lambda m: (not m['metadata'].get('ready'), not m['metadata'].get('default')))
        result['image_models'] = list(dict.fromkeys([m['id'] for m in workflows] + [m['id'] for m in details] + list(provider.get('image_models') or [])))
    result['image_model_details'] = details
    return result


async def discover(provider, key, *, force=False):
    identity = cache_key(provider, key)
    cached = _catalogs.get(identity)
    if cached and not force and time.monotonic() - cached['updated'] < 60:
        return enriched(provider, key)
    base = str(provider.get('base_url') or '').rstrip('/')
    if not base:
        return provider
    endpoint = base + ('/models' if base.endswith('/v1') else '/v1/models')
    headers = {'Accept': 'application/json'}
    if key:
        headers['Authorization'] = key if key.lower().startswith('bearer ') else 'Bearer ' + key
    async with httpx.AsyncClient(timeout=5, trust_env=False if provider['id'] == 'local-qwen-image' else True) as client:
        response = await client.get(endpoint, headers=headers)
        response.raise_for_status()
        payload = response.json()
    models = []
    for item in payload.get('data', []):
        if not isinstance(item, dict) or item.get('type') != 'image' or not isinstance(item.get('id'), str):
            continue
        meta = item.get('metadata') or {}
        if meta.get('protocol') != 'openai_images' or not isinstance(meta.get('parameters'), dict):
            continue
        metadata = {field: copy.deepcopy(meta[field]) for field in ('protocol', 'workflow_id', 'family', 'ready', 'supported',
            'default', 'min_request_references', 'max_request_references', 'input_modalities', 'reference_mode',
            'mask', 'parameters', 'missing_resources', 'alias') if field in meta}
        models.append({'id': item['id'], 'display_name': str(item.get('display_name') or item['id']), 'metadata': metadata})
    _catalogs[identity] = {'updated': time.monotonic(), 'models': models}
    if len(_catalogs) > 64:
        _catalogs.pop(next(iter(_catalogs)))
    return enriched(provider, key)


def validate_parameters(values, schema, path=''):
    if not isinstance(values, dict):
        raise HTTPException(422, '生成参数必须为对象')
    clean = {}
    for name, value in values.items():
        spec = schema.get(name)
        label = path + name
        if not spec:
            raise HTTPException(422, '所选模型不支持参数：' + label)
        kind = spec.get('type')
        if kind == 'object':
            clean[name] = validate_parameters(value, spec.get('properties', {}), label + '.')
            continue
        if kind == 'integer' and (isinstance(value, bool) or not isinstance(value, int)):
            raise HTTPException(422, label + ' 必须为整数')
        if kind == 'number' and (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)):
            raise HTTPException(422, label + ' 必须为有限数值')
        if kind == 'boolean' and not isinstance(value, bool) or kind == 'string' and not isinstance(value, str):
            raise HTTPException(422, label + ' 类型不正确')
        if 'enum' in spec and value not in spec['enum']:
            raise HTTPException(422, label + ' 不在可选范围')
        if kind in {'integer', 'number'} and (value < spec.get('minimum', -math.inf) or value > spec.get('maximum', math.inf)):
            raise HTTPException(422, label + ' 超出范围')
        clean[name] = value
    return clean


def prepare(provider, model, values, reference_count):
    detail = next((m for m in provider.get('image_model_details', []) if m['id'] == model), None)
    if not detail:
        if values:
            raise HTTPException(422, '此模型未提供生成参数定义，请刷新 API 目录后重试')
        return {}
    meta = detail['metadata']
    if meta.get('ready') is False or meta.get('supported') is False:
        raise HTTPException(422, '所选工作流尚未就绪，请在 MiniMax 模型中心补齐资源')
    if not meta.get('min_request_references', 0) <= reference_count <= meta.get('max_request_references', 20):
        raise HTTPException(422, f"此工作流支持 {meta.get('min_request_references', 0)}～{meta.get('max_request_references', 20)} 张参考图")
    return validate_parameters(values, {k: v for k, v in meta['parameters'].items() if k in PARAMETERS})


def multipart_parameters(values):
    return {key: json.dumps(value, ensure_ascii=False, separators=(',', ':')) if isinstance(value, (dict, list, bool)) else str(value)
            for key, value in values.items()}
