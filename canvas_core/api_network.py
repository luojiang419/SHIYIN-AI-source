"""平台级HTTP线路选择：提交前探测，业务请求不换线路重放。"""
from __future__ import annotations

import asyncio
from contextvars import ContextVar
from contextlib import contextmanager
import ipaddress
import json
import logging
import threading
import time
from urllib.parse import urlsplit
from urllib.request import getproxies, proxy_bypass

import httpx as _httpx

_providers = lambda: []
_key = lambda provider_id: ''
_scope = ContextVar('api_network_scope', default={})
_cache = {}
_lock = threading.Lock()
LOG = logging.getLogger(__name__)


def __getattr__(name):
    return getattr(_httpx, name)


def normalize_mode(value):
    mode = str(value or 'auto').strip().lower()
    if mode not in {'auto', 'direct', 'proxy'}:
        raise ValueError('连接方式仅支持自动、直连或代理')
    return mode


def local_host(host):
    host = (host or '').lower().rstrip('.')
    if host == 'localhost' or host.endswith(('.localhost', '.local', '.lan')):
        return True
    try:
        address = ipaddress.ip_address(host)
        return address.is_private or address.is_loopback or address.is_link_local
    except ValueError:
        return False


def system_proxy(url):
    parsed = urlsplit(str(url))
    proxies = getproxies()
    value = proxies.get(parsed.scheme) or proxies.get('all')
    if value and '://' not in value:
        value = 'http://' + value
    return value


def same_origin(a, b):
    try:
        a, b = _httpx.URL(a), _httpx.URL(b)
        return bool(a.host) and (a.scheme, a.host, a.port) == (b.scheme, b.host, b.port)
    except (ValueError, _httpx.InvalidURL):
        return False


def provider_for(request):
    scoped = _scope.get()
    if request.extensions.get('api_provider_id'):
        scoped = {**scoped, 'provider_id': request.extensions['api_provider_id']}
    records = _providers()
    candidates = []
    for item in records:
        addresses = [item.get(name) for name in ('base_url', 'responses_endpoint', 'image_generation_endpoint', 'image_edit_endpoint')]
        if any(address and same_origin(str(request.url), address) for address in addresses):
            candidates.append(item)
    # 验证/模型发现可使用尚未保存的地址与连接方式。
    if scoped.get('temporary') and same_origin(str(request.url), scoped.get('base_url', '')):
        stored = next((p for p in records if p.get('id') == scoped.get('provider_id')), {})
        return {**stored, **scoped}
    preferred = next((p for p in candidates if p.get('id') == scoped.get('provider_id')), None)
    if preferred:
        return preferred
    token = request.headers.get('authorization', '').removeprefix('Bearer ').strip() or request.headers.get('x-api-key', '') or request.headers.get('x-goog-api-key', '')
    if token:
        matching = [p for p in candidates if _key(p.get('id')) == token]
        if matching:
            candidates = matching
    return candidates[0] if candidates else None


def probe(url, proxy):
    # 不附带API Key、查询参数、请求体，不调用生成POST，也不跟随重定向。
    target = str(_httpx.URL(url).copy_with(query=None, fragment=None))
    try:
        with _httpx.Client(proxy=proxy, trust_env=False, timeout=_httpx.Timeout(4, connect=2)) as client:
            response = client.head(target)
        return response.status_code < 500 and response.status_code != 407
    except (_httpx.HTTPError, ValueError, ImportError):
        return False


def route_for(request, provider):
    mode = normalize_mode(provider.get('connection_mode'))
    if mode == 'direct' or mode == 'auto' and local_host(request.url.host):
        return None
    proxy = system_proxy(request.url)
    if mode == 'proxy':
        if not proxy:
            raise _httpx.ConnectError('已选择代理，但未找到适用于该地址的系统/环境代理，请配置代理或改用自动/直连', request=request)
        return proxy
    if proxy_bypass(request.url.host):
        return None
    if not proxy:
        return None
    key = (provider.get('id'), request.url.scheme, request.url.host, request.url.port, proxy)
    with _lock:
        cached = _cache.get(key)
    if cached and time.monotonic() - cached[0] < 120:
        return cached[1]
    if probe(request.url, None):
        chosen = None
    elif probe(request.url, proxy):
        chosen = proxy
    else:
        raise _httpx.ConnectError('直连和系统代理均未通过连接检测；尚未提交请求，请检查地址或网络后重试', request=request)
    with _lock:
        if len(_cache) > 256:
            _cache.clear()
        _cache[key] = (time.monotonic(), chosen)
    LOG.info('API线路选择 platform=%s route=%s host=%s', provider.get('id', ''), 'proxy' if chosen else 'direct', request.url.host)
    return chosen


def invalidate():
    with _lock:
        _cache.clear()


@contextmanager
def provider_scope(provider_id):
    token = _scope.set({**_scope.get(), 'provider_id': provider_id})
    try:
        yield
    finally:
        _scope.reset(token)


class RoutedTransport(_httpx.BaseTransport):
    def __init__(self, options):
        self.options = options
        self.fallback = None
        self.routes = {}

    def handle_request(self, request):
        provider = provider_for(request)
        if provider is None:
            if self.fallback is None:
                self.fallback = _httpx.Client(**self.options)
            return self.fallback.send(request, stream=True)
        route = route_for(request, provider)
        if route not in self.routes:
            self.routes[route] = _httpx.HTTPTransport(proxy=route, trust_env=False, **{k: v for k, v in self.options.items() if k in {'verify', 'cert', 'http1', 'http2', 'limits'}})
        try:
            return self.routes[route].handle_request(request)
        except _httpx.TransportError:
            invalidate()
            raise

    def close(self):
        if self.fallback is not None:
            self.fallback.close()
        for transport in self.routes.values():
            transport.close()


class AsyncRoutedTransport(_httpx.AsyncBaseTransport):
    def __init__(self, options):
        self.options = options
        self.fallback = None
        self.routes = {}

    async def handle_async_request(self, request):
        provider = provider_for(request)
        if provider is None:
            if self.fallback is None:
                self.fallback = _httpx.AsyncClient(**self.options)
            return await self.fallback.send(request, stream=True)
        route = await asyncio.to_thread(route_for, request, provider)
        if route not in self.routes:
            self.routes[route] = _httpx.AsyncHTTPTransport(proxy=route, trust_env=False, **{k: v for k, v in self.options.items() if k in {'verify', 'cert', 'http1', 'http2', 'limits'}})
        try:
            return await self.routes[route].handle_async_request(request)
        except _httpx.TransportError:
            invalidate()
            raise

    async def aclose(self):
        if self.fallback is not None:
            await self.fallback.aclose()
        for transport in self.routes.values():
            await transport.aclose()


class Client(_httpx.Client):
    def __init__(self, *args, **kwargs):
        if not any(kwargs.get(k) is not None for k in ('transport', 'proxy', 'mounts')):
            kwargs['transport'] = RoutedTransport({k: v for k, v in kwargs.items() if k in {'verify', 'cert', 'http1', 'http2', 'limits', 'trust_env'}})
            kwargs['trust_env'] = False
        super().__init__(*args, **kwargs)


class AsyncClient(_httpx.AsyncClient):
    def __init__(self, *args, **kwargs):
        if not any(kwargs.get(k) is not None for k in ('transport', 'proxy', 'mounts')):
            kwargs['transport'] = AsyncRoutedTransport({k: v for k, v in kwargs.items() if k in {'verify', 'cert', 'http1', 'http2', 'limits', 'trust_env'}})
            kwargs['trust_env'] = False
        super().__init__(*args, **kwargs)


def post(url, **kwargs):
    with Client() as client:
        return client.post(url, **kwargs)


class NetworkScopeMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        headers = dict(scope.get('headers', []))
        content_type = headers.get(b'content-type', b'').lower()
        try:
            length = int(headers.get(b'content-length', b'0'))
        except ValueError:
            length = 0
        messages, value = [], {}
        if scope['path'].startswith('/api/providers/') and scope['path'].endswith('/fetch-models'):
            value['provider_id'] = scope['path'].split('/')[3]
        if b'application/json' in content_type and 0 < length <= 2 * 1024 * 1024:
            while True:
                message = await receive()
                messages.append(message)
                if not message.get('more_body'):
                    break
            try:
                body = json.loads(b''.join(m.get('body', b'') for m in messages))
                if isinstance(body, dict):
                    value['provider_id'] = body.get('provider_id') or body.get('provider') or body.get('image_provider')
                    if scope['path'] in {'/api/providers/test-connection', '/api/providers/fetch-models', '/api/providers/probe-async'}:
                        value.update(temporary=True, base_url=body.get('base_url', ''))
                        if 'connection_mode' in body:
                            value['connection_mode'] = body['connection_mode']
            except (ValueError, TypeError):
                pass
        async def replay():
            return messages.pop(0) if messages else await receive()
        token = _scope.set(value)
        try:
            await self.app(scope, replay, send)
        finally:
            _scope.reset(token)


def register_api_network(app, namespace):
    global _providers, _key
    _providers = namespace['load_api_providers']
    _key = namespace['provider_env_key_value']
    # 只替换应用请求入口的模块引用，不修改全局第三方httpx或下载器。
    import sys
    namespace['httpx'] = sys.modules[__name__]
    original_llm = namespace['request_llm_json']
    async def routed_llm(transport, *args, **kwargs):
        with provider_scope((transport.get('provider') or {}).get('id')):
            return await original_llm(transport, *args, **kwargs)
    namespace['request_llm_json'] = routed_llm
    for name in ('canvas_core.atlas.shiyin_bridge', 'canvas_core.linkfox_video'):
        module = sys.modules.get(name)
        if module is not None:
            module.httpx = sys.modules[__name__]
    app.add_middleware(NetworkScopeMiddleware)
