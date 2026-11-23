"""任务331第二批：模型启动校验按已校验标记跳过 SHA-256，标记不符时回退全量。"""
import hashlib
import json
import os
from pathlib import Path
from unittest.mock import patch

import pytest

from canvas_core import depth_models, dwpose_models
from canvas_core.depth_models import DepthModelManager, DepthModelSpec
from canvas_core.dwpose_models import DWPoseModelManager, DWPoseModelSpec

DETECTOR = b"detector-model-bytes"
POSE = b"pose-model-bytes!"


def dwpose_manager(root: Path):
    specs = (
        DWPoseModelSpec("yolox_l.onnx", len(DETECTOR), hashlib.sha256(DETECTOR).hexdigest(), "official://detector"),
        DWPoseModelSpec("dw-ll_ucoco_384.onnx", len(POSE), hashlib.sha256(POSE).hexdigest(), "official://pose"),
    )
    return DWPoseModelManager(root, specs=specs, domestic_archive_url="domestic://zip", domestic_archive_size=1,
                              proxy_provider=lambda: {})


def depth_manager(root: Path):
    specs = (
        DepthModelSpec("model.onnx", len(DETECTOR), hashlib.sha256(DETECTOR).hexdigest(), "official://a", "domestic://a"),
        DepthModelSpec("model.onnx_data", len(POSE), hashlib.sha256(POSE).hexdigest(), "official://b", "domestic://b"),
    )
    return DepthModelManager(root, specs=specs, proxy_provider=lambda: {})


CASES = [
    pytest.param(dwpose_manager, dwpose_models, id="dwpose"),
    pytest.param(depth_manager, depth_models, id="depth"),
]


def install(manager):
    manager.model_root.mkdir(parents=True, exist_ok=True)
    for spec, content in zip(manager.specs, (DETECTOR, POSE)):
        manager.model_path(spec.name).write_bytes(content)


def ensure_counting(manager, module):
    real = module.sha256_file
    calls = []

    def counting(path, *args, **kwargs):
        calls.append(Path(path).name)
        return real(path, *args, **kwargs)

    with patch.object(module, "sha256_file", side_effect=counting), \
            patch.object(manager, "_download_url", side_effect=AssertionError("不应联网")):
        assert manager.ensure_now() is True
    return calls


@pytest.mark.parametrize("factory,module", CASES)
def test_second_start_skips_hash_when_size_and_mtime_match(tmp_path, factory, module):
    first = factory(tmp_path / "models")
    install(first)
    assert len(ensure_counting(first, module)) == 2, "首次启动全量校验两个文件"
    marker = json.loads(first.verified_marker_path.read_text(encoding="utf-8"))
    assert set(marker["files"]) == {spec.name for spec in first.specs}
    for spec in first.specs:
        stat = first.model_path(spec.name).stat()
        assert marker["files"][spec.name] == {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "sha256": spec.sha256}
    second = factory(tmp_path / "models")
    assert ensure_counting(second, module) == [], "标记一致时不再计算 SHA-256"
    assert second.status()["ready"] is True


@pytest.mark.parametrize("factory,module", CASES)
def test_mtime_change_falls_back_to_full_hash(tmp_path, factory, module):
    manager = factory(tmp_path / "models")
    install(manager)
    ensure_counting(manager, module)
    target = manager.model_path(manager.specs[1].name)
    stat = target.stat()
    os.utime(target, ns=(stat.st_atime_ns, stat.st_mtime_ns + 2_000_000_000))
    again = factory(tmp_path / "models")
    assert len(ensure_counting(again, module)) == 2
    # 全量通过后标记更新，第三次启动又能跳过。
    third = factory(tmp_path / "models")
    assert ensure_counting(third, module) == []


@pytest.mark.parametrize("factory,module", CASES)
def test_tampered_content_with_new_mtime_is_rejected(tmp_path, factory, module):
    manager = factory(tmp_path / "models")
    install(manager)
    ensure_counting(manager, module)
    target = manager.model_path(manager.specs[0].name)
    target.write_bytes(b"x" * len(DETECTOR))
    again = factory(tmp_path / "models")
    assert again.verify_installed_cached() is False


@pytest.mark.parametrize("factory,module", CASES)
def test_expected_digest_change_forces_full_verification(tmp_path, factory, module):
    manager = factory(tmp_path / "models")
    install(manager)
    ensure_counting(manager, module)
    marker = json.loads(manager.verified_marker_path.read_text(encoding="utf-8"))
    marker["files"][manager.specs[0].name]["sha256"] = "0" * 64
    manager.verified_marker_path.write_text(json.dumps(marker), encoding="utf-8")
    again = factory(tmp_path / "models")
    assert len(ensure_counting(again, module)) == 2


@pytest.mark.parametrize("factory,module", CASES)
def test_corrupt_marker_and_missing_file_are_safe(tmp_path, factory, module):
    manager = factory(tmp_path / "models")
    install(manager)
    manager.verified_marker_path.write_text("{not json", encoding="utf-8")
    assert len(ensure_counting(manager, module)) == 2
    manager.model_path(manager.specs[1].name).unlink()
    assert factory(tmp_path / "models").verify_installed_cached() is False


@pytest.mark.parametrize("factory,module", CASES)
def test_explicit_verify_installed_always_hashes(tmp_path, factory, module):
    # 下载/安装完成后的校验路径走 verify_installed，必须保持全量。
    manager = factory(tmp_path / "models")
    install(manager)
    ensure_counting(manager, module)
    real = module.sha256_file
    calls = []
    with patch.object(module, "sha256_file", side_effect=lambda path, *a, **k: calls.append(path) or real(path, *a, **k)):
        assert manager.verify_installed() is True
    assert len(calls) == 2


def test_download_path_still_verifies_with_full_hash(tmp_path):
    manager = depth_manager(tmp_path / "models")
    contents = {"domestic://a": DETECTOR, "domestic://b": POSE}

    def download(url, target, *_args):
        target.write_bytes(contents[url])

    real = depth_models.sha256_file
    calls = []
    with patch.object(manager, "_download_url", side_effect=download), \
            patch.object(depth_models, "sha256_file", side_effect=lambda path, *a, **k: calls.append(Path(path).name) or real(path, *a, **k)):
        assert manager.ensure_now() is True
    # 候选文件校验 + 安装后全量 verify_installed 都要计算摘要。
    assert calls.count("model.onnx") >= 1 and calls.count("model.onnx_data") >= 1
    assert len(calls) >= 4
    assert manager.verified_marker_path.is_file()
