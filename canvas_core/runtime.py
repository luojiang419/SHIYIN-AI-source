from __future__ import annotations

import argparse
import os
import sys
import json
import threading
import time
import logging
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


def bootstrap_runtime(argv: Optional[Iterable[str]] = None) -> RuntimeOptions:
    """Read backend flags before main.py resolves any filesystem paths."""

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--host", default=os.getenv("CANVAS_HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.getenv("CANVAS_PORT", "3000")))
    parser.add_argument("--data-dir", default=os.getenv("CANVAS_DATA_DIR", ""))
    parser.add_argument("--app-root", default=os.getenv("CANVAS_APP_ROOT", ""))
    parser.add_argument("--portable-root", default=os.getenv("CANVAS_PORTABLE_ROOT", ""))
    parser.add_argument("--desktop-token", default=os.getenv("CANVAS_DESKTOP_TOKEN", ""))
    parser.add_argument("--parent-pid", type=int, default=int(os.getenv("CANVAS_PARENT_PID", "0") or 0))
    parser.add_argument("--runtime-mode", default=os.getenv("CANVAS_RUNTIME_MODE", "source"))
    parsed, _unknown = parser.parse_known_args(list(argv) if argv is not None else sys.argv[1:])

    # 桌面宿主在首选端口冲突时传入 0，让操作系统原子地分配临时端口。
    # 其他调用方仍可继续使用显式的 1-65535 端口。
    if not (0 <= parsed.port <= 65535):
        raise ValueError(f"端口必须位于 0-65535：{parsed.port}")

    env_updates = {
        "CANVAS_HOST": parsed.host,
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
        host=str(parsed.host),
        port=int(parsed.port),
        data_dir=str(parsed.data_dir),
        app_root=str(parsed.app_root),
        portable_root=str(parsed.portable_root),
        desktop_token=str(parsed.desktop_token),
        parent_pid=max(0, int(parsed.parent_pid)),
        mode=str(parsed.runtime_mode or "source"),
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
    )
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

    try:
        threading.Thread(target=publish_bound_port, name="canvas-port-publish", daemon=True).start()
        server.run()
    finally:
        run_shutdown_callbacks()
        _clear_runtime_files()
        _ACTIVE_PORT = RUNTIME_OPTIONS.port
        _ACTIVE_SERVER = None
