"""Validate the bundled macOS backend without using user data or API keys."""
from __future__ import annotations

import argparse
import http.cookiejar
import json
import os
import secrets
import shlex
import signal
import socket
import subprocess
import tempfile
import time
import urllib.request
from urllib.parse import urlencode
from pathlib import Path


def free_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def request_json(
    url: str,
    token: str = "",
    method: str = "GET",
    opener: urllib.request.OpenerDirector | None = None,
    payload: dict | None = None,
) -> dict:
    headers = {"X-Desktop-Token": token} if token else {}
    data = b"" if method == "POST" else None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, headers=headers, data=data, method=method)
    open_request = opener.open if opener else urllib.request.urlopen
    with open_request(request, timeout=2) as response:
        return json.loads(response.read().decode("utf-8"))


def wait_for_health(process: subprocess.Popen, port: int, timeout: float = 60) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            detail = (process.stderr.read() if process.stderr else b"").decode("utf-8", "replace")
            raise SystemExit(f"Process exited early ({process.returncode}): {detail[-2000:]}")
        try:
            health = request_json(f"http://127.0.0.1:{port}/api/health")
            if health.get("status") == "ok":
                return health
        except Exception:
            time.sleep(0.2)
    raise SystemExit("Backend did not become healthy")


def authenticated_runtime_info(port: int, desktop_token: str) -> dict:
    base_url = f"http://127.0.0.1:{port}"
    cookie_jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookie_jar))
    query = urlencode({"token": desktop_token})
    with opener.open(f"{base_url}/api/auth/bootstrap?{query}", timeout=3) as response:
        response.read()
    request_json(
        f"{base_url}/api/account/register", method="POST", opener=opener,
        payload={"account": "MacSmoke", "password": secrets.token_urlsafe(24)},
    )
    if not any(cookie.name == "canvas_desktop_account_session" for cookie in cookie_jar):
        raise SystemExit("Desktop registration did not create a desktop account session")
    with opener.open(f"{base_url}/", timeout=3) as response:
        if response.geturl() != f"{base_url}/" or not response.read():
            raise SystemExit("The desktop account could not open the workbench")
    return request_json(f"{base_url}/api/runtime/info", opener=opener)


def backend_desktop_token(pid: int) -> str:
    command = subprocess.check_output(["ps", "-ww", "-o", "command=", "-p", str(pid)], text=True)
    args = shlex.split(command)
    return args[args.index("--desktop-token") + 1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    args = parser.parse_args()
    app = args.app.resolve()
    resources = app / "Contents" / "Resources"
    app_root = resources / "app"
    backend = app_root / "backend" / "lw-canvas-backend" / "lw-canvas-backend"
    web_root = app_root / "web"
    if not backend.is_file() or not os.access(backend, os.X_OK):
        raise SystemExit(f"Missing executable backend: {backend}")
    for required in (web_root / "index.html", app_root / "VERSION"):
        if not required.is_file() or required.stat().st_size <= 0:
            raise SystemExit(f"Missing bundle resource: {required}")

    port = free_port()
    token = "macos-bundle-smoke-token"
    with tempfile.TemporaryDirectory(prefix="shiyin-macos-smoke-") as temporary:
        data_root = Path(temporary) / "data"
        command = [
            str(backend), "--data-dir", str(data_root), "--app-root", str(app_root),
            "--portable-root", str(resources), "--host", "127.0.0.1", "--port", str(port),
            "--desktop-token", token, "--runtime-mode", "desktop",
        ]
        process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            wait_for_health(process, port, 45)
            version = authenticated_runtime_info(port, token)
            expected = (app_root / "VERSION").read_text(encoding="utf-8").strip()
            actual = str(version.get("version") or version.get("current_version") or "").strip()
            if actual != expected:
                raise SystemExit(f"Version mismatch: expected {expected}, got {actual}")
            print(json.dumps({"health": "ok", "version": actual, "backend": str(backend)}))
        finally:
            try:
                request_json(f"http://127.0.0.1:{port}/api/runtime/shutdown", token, "POST")
            except Exception:
                pass
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=5)

    app_executable = next(
        (candidate for candidate in (
            app / "Contents" / "MacOS" / "LW-Infinite-Canvas",
            app / "Contents" / "MacOS" / "LW无限画布",
        ) if candidate.is_file()),
        None,
    )
    if app_executable is None:
        raise SystemExit("Missing macOS desktop executable in app bundle")
    with tempfile.TemporaryDirectory(prefix="shiyin-macos-desktop-smoke-") as temporary:
        smoke_desktop(app, app_executable, app_root, Path(temporary) / "data")


def smoke_desktop(app: Path, app_executable: Path, app_root: Path, data_root: Path) -> None:
    app_port = free_port()
    config_dir = data_root / "config"
    config_dir.mkdir(parents=True, exist_ok=True)
    (config_dir / "app.json").write_text(json.dumps({
        "host": "127.0.0.1",
        "port": app_port,
        "lan_enabled": False,
        "cache_max_bytes": 1024 * 1024 * 1024,
        "close_behavior": "exit",
    }), encoding="utf-8")
    desktop = subprocess.Popen(
        ["open", "-n", "-W", "--env", f"CANVAS_DATA_DIR={data_root}", str(app)],
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
    )
    backend_pid = 0
    try:
        health = wait_for_health(desktop, app_port)
        backend_pid = int(health["pid"])
        info = authenticated_runtime_info(app_port, backend_desktop_token(backend_pid))
        actual = str(info.get("version") or "").strip()
        expected = (app_root / "VERSION").read_text(encoding="utf-8").strip()
        if actual != expected:
            raise SystemExit(f"Desktop version mismatch: expected {expected}, got {actual}")
        paths = info.get("paths") or {}
        if Path(paths.get("app_root") or "").resolve() != app_root.resolve():
            raise SystemExit(f"Desktop app_root mismatch: {paths.get('app_root')}")
        if Path(paths.get("data_root") or "").resolve() != data_root.resolve():
            raise SystemExit(f"Desktop data_root mismatch: {paths.get('data_root')}")
        backend_pid = int(info.get("pid") or 0)
        print(json.dumps({
            "desktop": "ok", "health": "ok", "version": actual,
            "app_root": str(app_root), "data_root": str(data_root),
        }))
    finally:
        subprocess.run(
            ["pkill", "-TERM", "-f", str(app_executable)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
        )
        try:
            desktop.wait(timeout=8)
        except subprocess.TimeoutExpired:
            desktop.terminate()
            desktop.wait(timeout=5)
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            try:
                request_json(f"http://127.0.0.1:{app_port}/api/health")
            except Exception:
                break
            time.sleep(0.2)
        else:
            if backend_pid > 0:
                os.kill(backend_pid, signal.SIGTERM)
            raise SystemExit("Desktop backend did not stop after its parent exited")


if __name__ == "__main__":
    main()
