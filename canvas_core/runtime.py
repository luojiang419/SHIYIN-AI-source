from __future__ import annotations

import argparse
import os
import sys
import json
import threading
import time
import logging
import gzip
import io
from dataclasses import dataclass
from contextlib import contextmanager
from pathlib import Path
from typing import Iterable, Optional


@dataclass(frozen=True)
class RuntimeOptions:
    host: str
    port: int
    data_dir: str
    app_root: str
    portable_root: str
    desktop_token: str
    parent_pid: int
    mode: str
    create_admin: Optional[str] = None
    admin_port: Optional[int] = None
    local_management: bool = False


def bootstrap_runtime(argv: Optional[Iterable[str]] = None) -> RuntimeOptions:
    """Read backend flags before main.py resolves any filesystem paths."""

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--host", default=os.getenv("CANVAS_HOST"))
    parser.add_argument("--port", type=int, default=int(os.getenv("CANVAS_PORT", "3000")))
    parser.add_argument("--local-management", action="store_true", help="本机开发工具箱免管理员登录")
    parser.add_argument("--admin-port", type=int, default=os.getenv("CANVAS_ADMIN_PORT"))
    parser.add_argument("--data-dir", default=os.getenv("CANVAS_DATA_DIR", ""))
    parser.add_argument("--app-root", default=os.getenv("CANVAS_APP_ROOT", ""))
    parser.add_argument("--portable-root", default=os.getenv("CANVAS_PORTABLE_ROOT", ""))
    parser.add_argument("--desktop-token", default=os.getenv("CANVAS_DESKTOP_TOKEN", ""))
    parser.add_argument("--parent-pid", type=int, default=int(os.getenv("CANVAS_PARENT_PID", "0") or 0))
    parser.add_argument("--runtime-mode", choices=("source", "desktop", "server"),
                        default=os.getenv("CANVAS_RUNTIME_MODE") or "source")
    parser.add_argument("--create-admin", metavar="ACCOUNT")
    parsed, _unknown = parser.parse_known_args(list(argv) if argv is not None else sys.argv[1:])
    host = parsed.host or ("127.0.0.1" if parsed.runtime_mode == "server" else "0.0.0.0")

    # 桌面宿主在首选端口冲突时传入 0，让操作系统原子地分配临时端口。
    # 其他调用方仍可继续使用显式的 1-65535 端口。
    if not (0 <= parsed.port <= 65535):
        raise ValueError(f"端口必须位于 0-65535：{parsed.port}")
    admin_port = None
    if parsed.runtime_mode == "server":
        admin_port = parsed.admin_port if parsed.admin_port is not None else parsed.port + 1
        if not 1 <= parsed.port <= 65535 or not 1 <= admin_port <= 65535 or admin_port == parsed.port:
            raise ValueError("服务端模式的美工端口和管理端口必须是不同的 1-65535 端口")

    env_updates = {
        "CANVAS_HOST": host,
        "CANVAS_PORT": str(parsed.port),
        "CANVAS_DATA_DIR": parsed.data_dir,
        "CANVAS_APP_ROOT": parsed.app_root,
        "CANVAS_PORTABLE_ROOT": parsed.portable_root,
        "CANVAS_DESKTOP_TOKEN": parsed.desktop_token,
        "CANVAS_PARENT_PID": str(parsed.parent_pid),
        "CANVAS_RUNTIME_MODE": parsed.runtime_mode,
    }
    for key, value in env_updates.items():
        if value != "":
            os.environ[key] = value

    return RuntimeOptions(
        host=host,
        port=int(parsed.port),
        data_dir=str(parsed.data_dir),
        app_root=str(parsed.app_root),
        portable_root=str(parsed.portable_root),
        desktop_token=str(parsed.desktop_token),
        parent_pid=max(0, int(parsed.parent_pid)),
        mode=str(parsed.runtime_mode or "source"),
        create_admin=parsed.create_admin,
        admin_port=admin_port,
        local_management=bool(parsed.local_management and parsed.runtime_mode == "server"),
    )


RUNTIME_OPTIONS = bootstrap_runtime()

_ACTIVE_SERVER = None
_ACTIVE_PORT = RUNTIME_OPTIONS.port
_SHUTDOWN_CALLBACKS = []
_SHUTDOWN_CALLBACK_LOCK = threading.RLock()


def register_shutdown_callback(callback):
    with _SHUTDOWN_CALLBACK_LOCK:
        if callback not in _SHUTDOWN_CALLBACKS:
            _SHUTDOWN_CALLBACKS.append(callback)
    def unsubscribe():
        with _SHUTDOWN_CALLBACK_LOCK:
            if callback in _SHUTDOWN_CALLBACKS:
                _SHUTDOWN_CALLBACKS.remove(callback)
    return unsubscribe


def run_shutdown_callbacks():
    with _SHUTDOWN_CALLBACK_LOCK:
        callbacks = list(_SHUTDOWN_CALLBACKS)
    for callback in callbacks:
        try:
            callback()
        except Exception:
            logging.getLogger(__name__).debug("后台资源关闭失败", exc_info=True)


def active_port() -> int:
    return _ACTIVE_PORT


def request_shutdown() -> bool:
    server = _ACTIVE_SERVER
    if server is None:
        return False
    server.should_exit = True
    run_shutdown_callbacks()
    return True


@contextmanager
def _runtime_state_lock(root):
    root.mkdir(parents=True, exist_ok=True)
    with (root / 'backend-state.lock').open('a+b') as handle:
        if handle.tell() == 0:
            handle.write(b'0')
            handle.flush()
        deadline = time.monotonic() + 2
        locked = False
        while not locked:
            try:
                handle.seek(0)
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
            except OSError:
                if time.monotonic() >= deadline:
                    raise TimeoutError('运行状态文件锁超时')
                time.sleep(0.02)
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == 'nt':
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _write_runtime_state(status: str, port: Optional[int] = None) -> None:
    root = Path(RUNTIME_OPTIONS.data_dir or os.getenv("CANVAS_DATA_DIR", "data")) / "run"
    root.mkdir(parents=True, exist_ok=True)
    payload = {
        "pid": os.getpid(),
        "parent_pid": RUNTIME_OPTIONS.parent_pid,
        "host": RUNTIME_OPTIONS.host,
        "port": RUNTIME_OPTIONS.port if port is None else port,
        "admin_port": RUNTIME_OPTIONS.admin_port,
        "mode": RUNTIME_OPTIONS.mode,
        "status": status,
        "updated_at": int(time.time() * 1000),
    }
    with _runtime_state_lock(root):
        temp = root / f'.backend.{os.getpid()}.json.tmp'
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(temp, root / "backend.json")
        (root / "backend.pid").write_text(str(os.getpid()) + "\n", encoding="ascii")


def _parent_alive(parent_pid: int) -> bool:
    if parent_pid <= 0:
        return True
    if os.name != "nt":
        try:
            os.kill(parent_pid, 0)
            return True
        except OSError:
            return False
    import ctypes
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    handle = kernel32.OpenProcess(0x00100000, False, parent_pid)
    if not handle:
        return False
    try:
        return kernel32.WaitForSingleObject(handle, 0) == 0x00000102
    finally:
        kernel32.CloseHandle(handle)


# 宿主退出后先请求优雅关闭；uvicorn 会等待未结束的请求、SSE 与线程池任务，
# 实测可超过 20 秒，超过期限就直接结束进程，避免留下占用端口和数据目录的后端。
PARENT_EXIT_GRACE_SECONDS = 8.0


def _clear_runtime_files() -> None:
    root = Path(RUNTIME_OPTIONS.data_dir or os.getenv('CANVAS_DATA_DIR', 'data')) / 'run'
    with _runtime_state_lock(root):
        try:
            payload = json.loads((root / 'backend.json').read_text(encoding='utf-8'))
        except (FileNotFoundError, ValueError):
            return
        if payload.get('pid') != os.getpid():
            return
        payload.update(status='stopped', updated_at=int(time.time() * 1000))
        temporary = root / f'.backend.{os.getpid()}.json.tmp'
        temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        os.replace(temporary, root / 'backend.json')
        pid_file = root / 'backend.pid'
        try:
            if pid_file.read_text(encoding='ascii').strip() == str(os.getpid()):
                pid_file.unlink()
        except FileNotFoundError:
            pass


def _force_exit_after_grace(grace: float, exit_func=os._exit) -> None:
    time.sleep(grace)
    try:
        _clear_runtime_files()
    except Exception:
        pass
    exit_func(0)


def _watch_parent() -> None:
    while _parent_alive(RUNTIME_OPTIONS.parent_pid):
        time.sleep(1)
    request_shutdown()
    _force_exit_after_grace(PARENT_EXIT_GRACE_SECONDS)


QUIET_ACCESS_LOGS_ENABLED = True
LAN_TEXT_GZIP_ENABLED = True


class QuietAccessLogFilter(logging.Filter):
    def filter(self, record):
        if not QUIET_ACCESS_LOGS_ENABLED or not isinstance(record.args, tuple) or len(record.args) < 5:
            return True
        path = str(record.args[2]).split('?', 1)[0]
        quiet = {'/api/health','/api/app-settings','/api/media-preview','/api/media-metadata'}
        return not (record.args[4] == 200 and path in quiet and getattr(record,'duration_ms',0) < 1000)


class ClientDisconnectLogFilter(logging.Filter):
    def filter(self, record):
        error = record.exc_info[1] if record.exc_info else None
        if getattr(error, 'winerror', None) == 10054:
            if not logging.getLogger(record.name).isEnabledFor(logging.DEBUG):
                return False
            record.levelno, record.levelname = logging.DEBUG, 'DEBUG'
        return True


class SelectiveGZipMiddleware:
    """只压缩LAN文本；媒体/范围响应/SSE透传，流式输出不缓存完整响应。"""
    def __init__(self, app, minimum_size=1000):
        self.app, self.minimum_size = app, minimum_size

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        started = time.perf_counter()
        request_headers = {key.lower():value for key,value in scope.get('headers', [])}
        client = (scope.get('client') or ('',0))[0]
        gzip_accepted = False
        for token in request_headers.get(b'accept-encoding',b'').decode('latin1').lower().split(','):
            pieces = [part.strip() for part in token.split(';')]
            if pieces[0] != 'gzip':
                continue
            try:
                quality = next((float(part[2:]) for part in pieces[1:] if part.startswith('q=')), 1.0)
                gzip_accepted = quality > 0
            except ValueError:
                pass
        eligible = LAN_TEXT_GZIP_ENABLED and gzip_accepted and client not in {'127.0.0.1','::1','localhost'} and b'range' not in request_headers
        start_message, compressor, buffer = None, None, None
        streaming = False

        async def wrapped_send(message):
            nonlocal start_message, compressor, buffer, streaming, eligible
            if message['type'] == 'http.response.start':
                elapsed = round((time.perf_counter()-started)*1000)
                if elapsed >= 1000:
                    logging.getLogger('uvicorn.error').warning('slow request %s %s status=%s elapsed_ms=%s',
                        scope.get('method','GET'),scope.get('path',''),message['status'],elapsed)
                headers = {key.lower():value for key,value in message.get('headers', [])}
                ctype = headers.get(b'content-type',b'').split(b';',1)[0].lower()
                text_type = ctype.startswith(b'text/') or ctype in {b'application/json',b'application/javascript',b'application/xml',b'application/wasm'} or ctype.endswith(b'+json')
                eligible = eligible and text_type and ctype != b'text/event-stream' and b'content-encoding' not in headers and b'content-range' not in headers and message['status'] not in {204,206,304}
                if not eligible:
                    return await send(message)
                start_message = dict(message)
                return
            if message['type'] != 'http.response.body' or not eligible:
                return await send(message)
            body, more = message.get('body',b''), message.get('more_body',False)
            if start_message is not None:
                if not more and len(body) < self.minimum_size:
                    await send(start_message)
                    start_message = None
                    eligible = False
                    return await send(message)
                streaming = more
                headers = [(k,v) for k,v in start_message.get('headers',[]) if k.lower() not in {b'content-length',b'vary'}]
                vary = next((v for k,v in start_message.get('headers',[]) if k.lower()==b'vary'),b'')
                if b'accept-encoding' not in vary.lower():
                    vary = vary + (b', ' if vary else b'') + b'Accept-Encoding'
                headers = [(k,b'W/'+v if k.lower()==b'etag' and not v.startswith(b'W/') else v) for k,v in headers]
                headers += [(b'content-encoding',b'gzip'),(b'vary',vary)]
                if not streaming:
                    body = gzip.compress(body,compresslevel=5,mtime=0)
                    headers.append((b'content-length',str(len(body)).encode()))
                else:
                    buffer = io.BytesIO()
                    compressor = gzip.GzipFile(mode='wb',fileobj=buffer,compresslevel=5,mtime=0)
                start_message['headers'] = headers
                await send(start_message)
                start_message = None
            if streaming:
                compressor.write(body)
                if more:
                    compressor.flush()
                else:
                    compressor.close()
                body = buffer.getvalue()
                buffer.seek(0); buffer.truncate()
            await send({**message,'body':body})

        try:
            await self.app(scope, receive, wrapped_send)
        finally:
            if compressor is not None and not compressor.closed:
                compressor.close()


def guard_static_file_scopes(static_class):
    if getattr(static_class, '_task333_scope_guard', False):
        return
    original_call, original_response = static_class.__call__, static_class.get_response
    async def guarded_call(self, scope, receive, send):
        if scope['type'] == 'websocket':
            return await send({'type':'websocket.close','code':1008})
        if scope['type'] != 'http':
            return
        return await original_call(self,scope,receive,send)
    async def guarded_response(self, path, scope):
        if scope.get('type') != 'http':
            from starlette.responses import Response
            return Response(status_code=404)
        return await original_response(self,path,scope)
    static_class.__call__, static_class.get_response = guarded_call, guarded_response
    static_class._task333_scope_guard = True


def configure_http_optimizations(app, static_class):
    guard_static_file_scopes(static_class)
    app.add_middleware(SelectiveGZipMiddleware)
    return True


def run_uvicorn(app) -> None:
    import uvicorn
    global _ACTIVE_PORT, _ACTIVE_SERVER
    config = uvicorn.Config(
        app,
        host=RUNTIME_OPTIONS.host,
        port=RUNTIME_OPTIONS.port,
        ws_ping_interval=None,
        ws_ping_timeout=None,
        workers=1,
        # 服务器模式由应用按显式可信代理清单读取原始连接和转发头。
        proxy_headers=RUNTIME_OPTIONS.mode != "server",
    )
    access_logger = logging.getLogger('uvicorn.access')
    if not any(isinstance(item, QuietAccessLogFilter) for item in access_logger.filters):
        access_logger.addFilter(QuietAccessLogFilter())
    for name in ('uvicorn.error','asyncio'):
        logger = logging.getLogger(name)
        if not any(isinstance(item, ClientDisconnectLogFilter) for item in logger.filters):
            logger.addFilter(ClientDisconnectLogFilter())
    server = uvicorn.Server(config)
    _ACTIVE_SERVER = server
    _write_runtime_state("starting")
    if RUNTIME_OPTIONS.parent_pid:
        threading.Thread(target=_watch_parent, name="canvas-parent-watch", daemon=True).start()
    def publish_bound_port() -> None:
        global _ACTIVE_PORT
        while not server.started and not server.should_exit:
            time.sleep(0.02)
        if not server.started:
            return
        for instance in getattr(server, "servers", []):
            for socket in getattr(instance, "sockets", []) or []:
                address = socket.getsockname()
                if len(address) >= 2 and isinstance(address[1], int):
                    _ACTIVE_PORT = address[1]
                    _write_runtime_state("running", _ACTIVE_PORT)
                    return

    sockets = []
    try:
        if RUNTIME_OPTIONS.admin_port is not None:
            # 同一个 ASGI 生命周期和任务队列，两个真实监听端口。先绑定全部端口，
            # 任一端口冲突即整体失败，不启动只有一端可用的半成品服务。
            sockets.append(config.bind_socket())
            config.port = RUNTIME_OPTIONS.admin_port
            original_host = config.host
            if RUNTIME_OPTIONS.local_management:
                config.host = '127.0.0.1'
            try:
                sockets.append(config.bind_socket())
            finally:
                config.port = RUNTIME_OPTIONS.port
                config.host = original_host
        threading.Thread(target=publish_bound_port, name="canvas-port-publish", daemon=True).start()
        server.run(sockets=sockets or None)
    finally:
        for bound_socket in sockets:
            bound_socket.close()
        run_shutdown_callbacks()
        _clear_runtime_files()
        _ACTIVE_PORT = RUNTIME_OPTIONS.port
        _ACTIVE_SERVER = None
