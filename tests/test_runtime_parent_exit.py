import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_backend_exits_within_grace_after_host_dies_even_if_shutdown_hangs():
    code = """
import threading, time
from fastapi import FastAPI
import canvas_core.runtime as runtime
runtime.PARENT_EXIT_GRACE_SECONDS = 1.5
# 非守护线程模拟优雅关闭之后仍不退出的任务
threading.Thread(target=lambda: time.sleep(120), daemon=False).start()
app = FastAPI()
@app.get('/health')
def health():
    return {'ok': True}
runtime.run_uvicorn(app)
"""
    host = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(4)"])
    with tempfile.TemporaryDirectory() as work:
        environment = {k: v for k, v in os.environ.items() if not k.startswith("CANVAS_")}
        environment.pop("PYTHONIOENCODING", None)
        environment.update({
            "CANVAS_DATA_DIR": str(Path(work) / "data"),
            "CANVAS_HOST": "127.0.0.1",
            "CANVAS_PORT": "0",
            "CANVAS_PARENT_PID": str(host.pid),
        })
        backend = subprocess.Popen([sys.executable, "-c", code], cwd=ROOT, env=environment,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            host.wait(timeout=15)
            died = time.monotonic()
            backend.wait(timeout=15)
            elapsed = time.monotonic() - died
            assert elapsed < 12, elapsed
            pid_file = Path(work) / "data" / "run" / "backend.pid"
            assert not pid_file.exists()
        finally:
            if backend.poll() is None:
                backend.kill()
            if host.poll() is None:
                host.kill()
