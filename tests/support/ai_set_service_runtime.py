"""用独立账号和data启动候选安装后端，供浏览器验收；不读取用户数据库。"""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
import requests


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", type=Path, required=True)
    parser.add_argument("--stage", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    stage = args.stage.resolve(); stage.mkdir(parents=True, exist_ok=True)
    data = stage / "data"
    token = secrets.token_urlsafe(32)
    command = [str(args.exe.resolve()), "--host", "127.0.0.1", "--port", "0", "--data-dir", str(data), "--app-root", str(root), "--portable-root", str(stage), "--runtime-mode", "server", "--desktop-token=" + token, "--parent-pid", str(os.getpid())]
    session = requests.Session(); process = None; base = None
    with (stage / "stdout.log").open("wb") as stdout, (stage / "stderr.log").open("wb") as stderr:
        try:
            process = subprocess.Popen(command, cwd=stage, stdout=stdout, stderr=stderr, creationflags=subprocess.CREATE_NO_WINDOW)
            for _ in range(250):
                if process.poll() is not None:
                    raise RuntimeError("候选后端提前退出")
                try:
                    state = json.loads((data / "run/backend.json").read_text(encoding="utf-8"))
                    if state.get("status") == "running" and state.get("pid") == process.pid:
                        base = f"http://127.0.0.1:{state['port']}"
                        if session.get(base + "/api/health", timeout=.5).status_code == 200:
                            break
                except (OSError, ValueError, requests.RequestException):
                    pass
                time.sleep(.2)
            else:
                raise RuntimeError("候选后端启动超时")
            credentials = {"account": "aisetvalidation", "password": "REDACTED_SECRET"}
            response = session.post(base + "/api/account/register", json=credentials, timeout=10)
            if response.status_code == 409:
                response = session.post(base + "/api/account/login", json=credentials, timeout=10)
            response.raise_for_status()
            capabilities = session.get(base + "/api/ai-set/capabilities", timeout=10)
            capabilities.raise_for_status()
            cookies = [{"name": c.name, "value": c.value, "domain": "127.0.0.1", "path": "/", "httpOnly": True, "secure": False, "sameSite": "Strict"} for c in session.cookies]
            (stage / "ready.json").write_text(json.dumps({"base": base, "cookies": cookies, "capabilities": capabilities.json()}), encoding="utf-8")
            deadline = time.time() + 600
            while time.time() < deadline and not (stage / "stop").exists() and process.poll() is None:
                time.sleep(.2)
        finally:
            if process and process.poll() is None:
                if base:
                    try:
                        session.post(base + "/api/runtime/shutdown", headers={"x-desktop-token": token}, timeout=4)
                    except requests.RequestException:
                        pass
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.terminate(); process.wait(timeout=10)


if __name__ == "__main__":
    main()
