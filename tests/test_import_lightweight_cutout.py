"""任务331第二批：抠图模块导入期不加载 cv2/numpy；main 导入期的 cv2 不再来自抠图链路。"""
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# 记录每次 cv2 被首次导入时的调用栈文件，用于判断是谁触发的。
TRACE_CV2 = r"""
import sys, traceback
class Trace:
    def find_spec(self, name, path=None, target=None):
        if name == 'cv2' and 'cv2' not in sys.modules:
            print('CV2_STACK=' + '|'.join(frame.filename for frame in traceback.extract_stack()))
        return None
sys.meta_path.insert(0, Trace())
"""


def run_python(code, tmp_path):
    env = {key: value for key, value in os.environ.items() if not key.startswith("CANVAS_")}
    env["CANVAS_DATA_DIR"] = str(tmp_path / "data")
    return subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=180)


def test_cutout_modules_import_without_cv2_or_numpy(tmp_path):
    result = run_python(
        "import sys; import canvas_core.cutout_api, canvas_core.cutout_engine; "
        "print('LOADED=' + ','.join(name for name in ('cv2', 'numpy') if name in sys.modules))",
        tmp_path,
    )
    assert result.returncode == 0, result.stderr
    assert "LOADED=\n" in result.stdout or result.stdout.strip().endswith("LOADED="), result.stdout


def test_cutout_functions_still_work_after_lazy_import(tmp_path):
    result = run_python(
        "import numpy as np; from canvas_core.cutout_engine import refine_alpha, mask_png, rgba_png; "
        "from PIL import Image; mask = np.zeros((8, 8), dtype=np.float32); mask[2:6, 2:6] = 1; "
        "alpha = refine_alpha(mask, 0.5, 1.0, [(3, 3)]); "
        "assert mask_png(alpha)[:4] == b'\\x89PNG'; assert rgba_png(Image.new('RGB', (8, 8)), alpha)[:4] == b'\\x89PNG'; print('OK')",
        tmp_path,
    )
    assert result.returncode == 0, result.stderr
    assert "OK" in result.stdout


def test_import_main_does_not_load_cv2_through_cutout(tmp_path):
    result = run_python(TRACE_CV2 + "\nimport main\n", tmp_path)
    assert result.returncode == 0, result.stderr[-2000:]
    stacks = [line for line in result.stdout.splitlines() if line.startswith("CV2_STACK=")]
    for stack in stacks:
        files = stack.split("=", 1)[1]
        assert "cutout_engine.py" not in files and "cutout_api.py" not in files, files
