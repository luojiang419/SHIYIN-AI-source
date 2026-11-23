"""任务331第二批：nvidia-smi 在进程内只调用一次，组件管理器、档位选择和状态接口复用结果。"""
import json
import subprocess
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from canvas_core import component_profiles as profiles
from canvas_core.depth_model_policy import select_depth_model_tier
from canvas_core.person_depth_components import PersonDepthComponentManager
from canvas_core.video_depth_runtime import probe_video_depth_capabilities

GPU_ROW = "RTX, 16384, 8.9, 576.80, GPU-new, 0\n"


@pytest.fixture
def fake_smi(monkeypatch):
    calls = []
    monkeypatch.setattr(profiles.platform, "system", lambda: "Windows")
    monkeypatch.setattr(profiles.platform, "machine", lambda: "AMD64")
    monkeypatch.setattr(profiles.shutil, "which", lambda _: "nvidia-smi")
    monkeypatch.delenv("CUDA_VISIBLE_DEVICES", raising=False)
    state = {"result": SimpleNamespace(returncode=0, stdout=GPU_ROW)}

    def run(*args, **kwargs):
        calls.append(args)
        result = state["result"]
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(profiles.subprocess, "run", run)
    profiles._NVIDIA_SMI_CACHE.clear()
    yield calls, state
    profiles._NVIDIA_SMI_CACHE.clear()


def test_startup_consumers_share_one_nvidia_smi_call(tmp_path, fake_smi):
    calls, _state = fake_smi
    # 与 storage_bootstrap 相同：四个组件管理器构造 + 深度档位选择。
    PersonDepthComponentManager(tmp_path / "person-depth")
    PersonDepthComponentManager(tmp_path / "video-depth", manifest_path=profiles.__file__.replace(
        "component_profiles.py", "video_depth_manifest.json"), component_name="video-depth", lan_path="video-depth")
    PersonDepthComponentManager(tmp_path / "video-depth-runtime", manifest_path=profiles.__file__.replace(
        "component_profiles.py", "video_depth_runtime_manifest.json"), component_name="video-depth-runtime",
        lan_path="video-depth-runtime", capability_provider=probe_video_depth_capabilities)
    PersonDepthComponentManager(tmp_path / "cutout-runtime", manifest_path=profiles.__file__.replace(
        "component_profiles.py", "cutout_runtime_manifest.json"), component_name="cutout-runtime", lan_path="cutout-runtime")
    selection = select_depth_model_tier(override="auto")
    for _ in range(5):
        select_depth_model_tier(override="auto")
    assert selection.tier == "quality"
    assert len(calls) == 1


def test_visible_devices_are_filtered_per_call_from_cached_output(fake_smi, monkeypatch):
    calls, _state = fake_smi
    assert profiles.probe_runtime_capabilities().accelerator == "cuda"
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
    assert profiles.probe_runtime_capabilities().accelerator == "cpu"
    assert len(calls) == 1


def test_failure_is_retried_after_short_window(fake_smi):
    calls, state = fake_smi
    state["result"] = subprocess.TimeoutExpired("nvidia-smi", 5)
    clock = [100.0]
    with patch.object(profiles.time, "monotonic", side_effect=lambda: clock[0]):
        assert profiles.probe_runtime_capabilities().accelerator == "cpu"
        assert profiles.probe_runtime_capabilities().accelerator == "cpu"
        assert len(calls) == 1
        state["result"] = SimpleNamespace(returncode=0, stdout=GPU_ROW)
        clock[0] += profiles.NVIDIA_SMI_FAILURE_RETRY_SECONDS + 1
        assert profiles.probe_runtime_capabilities().accelerator == "cuda"
        assert len(calls) == 2


def test_refresh_runtime_devices_requeries(fake_smi):
    calls, state = fake_smi
    assert profiles.probe_runtime_capabilities().gpu_uuid == "GPU-new"
    state["result"] = SimpleNamespace(returncode=0, stdout="Other, 4096, 7.5, 576.80, GPU-other, 0\n")
    assert profiles.probe_runtime_capabilities().gpu_uuid == "GPU-new"
    assert profiles.refresh_runtime_devices()[0].gpu_uuid == "GPU-other"
    assert len(calls) == 2


def test_component_status_route_does_not_rerun_nvidia_smi(fake_smi, tmp_path):
    import asyncio

    import httpx
    import main
    from canvas_core.accounts import AccountStore

    calls, _state = fake_smi
    store = AccountStore(tmp_path)
    store.initialize()
    token = store.create_session(store.register("状态管理员", "pw"))

    async def run():
        with patch.object(main, "ACCOUNT_STORE", store):
            transport = httpx.ASGITransport(app=main.app, client=("127.0.0.1", 50133))
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
                client.cookies.set(main.ACCOUNT_SESSION_COOKIE, token)
                for _ in range(3):
                    response = await client.get("/api/person-depth/component/status")
                    assert response.status_code == 200, response.text
                    assert json.loads(response.text)["model_tier"] in {"quality", "lite"}

    asyncio.run(run())
    assert len(calls) == 1
