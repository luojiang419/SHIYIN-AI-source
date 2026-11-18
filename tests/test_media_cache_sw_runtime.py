import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run_node_test(name):
    result = subprocess.run(
        ["node", "--test", f"tests/js/{name}"], cwd=ROOT, capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_service_worker_cache_faults_never_hold_responses():
    run_node_test("media_cache_startup.test.cjs")


def test_service_worker_lru_trim_and_persisted_byte_index():
    run_node_test("media_cache_lru.test.cjs")


def test_service_worker_static_cache_is_pruned():
    run_node_test("media_cache_static_trim.test.cjs")
