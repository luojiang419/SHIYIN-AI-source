import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent


def test_runtime_publishes_system_assigned_port_for_port_zero():
    code = """
from fastapi import FastAPI
from canvas_core.runtime import active_port, run_uvicorn

app = FastAPI()

@app.get('/health')
def health():
    return {'status': 'ok', 'port': active_port()}

run_uvicorn(app)
"""
    with tempfile.TemporaryDirectory() as work:
        data_root = Path(work) / "data"
        environment = {
            key: value for key, value in os.environ.items() if not key.startswith("CANVAS_")
        }
        environment.update(
            {
                "CANVAS_DATA_DIR": str(data_root),
                "CANVAS_HOST": "127.0.0.1",
                "CANVAS_PORT": "0",
            }
        )
        process = subprocess.Popen(
            [sys.executable, "-c", code],
            cwd=ROOT,
            env=environment,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            state_path = data_root / "run" / "backend.json"
            state = None
            for _ in range(150):
                if process.poll() is not None:
                    raise AssertionError(f"临时端口运行时提前退出：{process.returncode}")
                try:
                    candidate = json.loads(state_path.read_text(encoding="utf-8"))
                    if candidate.get("status") == "running" and int(candidate.get("port", 0)) > 0:
                        state = candidate
                        break
                except (FileNotFoundError, json.JSONDecodeError):
                    pass
                time.sleep(0.05)
            assert state is not None, "运行时未回报系统分配的临时端口"
            assert state["pid"] == process.pid
            assert state["port"] != 0
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(f"http://127.0.0.1:{state['port']}/health", timeout=3) as response:
                assert json.load(response) == {"status": "ok", "port": state["port"]}
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=10)
