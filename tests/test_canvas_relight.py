from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def test_relight_canvas_connections_ownership_and_history():
    checked = subprocess.run(['node', 'tests/support/canvas_relight_contract.cjs'], cwd=ROOT,
                             capture_output=True, text=True, encoding='utf-8')
    assert checked.returncode == 0, checked.stdout + checked.stderr
