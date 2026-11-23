import hashlib
from pathlib import Path
import runpy

import pytest


@pytest.fixture
def builder():
    return runpy.run_path(str(Path(__file__).resolve().parents[1] / "tools/prepare-person-depth-worker.py"))


def trusted_source(tmp_path, builder):
    source = tmp_path / "release-worker.exe"
    source.write_bytes(b"trusted published worker")
    builder["prepare_worker"].__globals__["PERSON_DEPTH_WORKER_512_SHA256"] = hashlib.sha256(source.read_bytes()).hexdigest()
    return source


def test_missing_and_corrupted_backend_overlay_are_repaired(tmp_path, builder):
    source = trusted_source(tmp_path, builder)
    backend = tmp_path / "backend"
    prepare = builder["prepare_worker"]
    target = prepare(backend, source)
    assert target.relative_to(backend).as_posix() == "worker-overlays/person-depth-worker-512.exe"
    assert target.read_bytes() == source.read_bytes()
    target.write_bytes(b"old or damaged worker")
    assert prepare(backend, source).read_bytes() == source.read_bytes()
    assert not list(target.parent.glob("*.tmp"))


def test_trusted_cached_backend_does_not_require_original_source(tmp_path, builder):
    source = trusted_source(tmp_path, builder)
    prepare = builder["prepare_worker"]
    backend = tmp_path / "backend"
    target = prepare(backend, source)
    source.unlink()
    assert prepare(backend) == target


@pytest.mark.parametrize("exists", [True, False])
def test_untrusted_or_missing_source_aborts_without_replacing_target(tmp_path, builder, exists):
    source = tmp_path / "invalid.exe"
    if exists:
        source.write_bytes(b"untrusted")
    target = tmp_path / "backend/worker-overlays/person-depth-worker-512.exe"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"existing")
    with pytest.raises(ValueError, match="SHA-256"):
        builder["prepare_worker"](target.parent.parent, source)
    assert target.read_bytes() == b"existing"


def test_build_source_environment_is_supported(tmp_path, builder, monkeypatch):
    source = trusted_source(tmp_path, builder)
    monkeypatch.setenv("CANVAS_PERSON_DEPTH_WORKER_BUILD_SOURCE", str(source))
    assert builder["prepare_worker"](tmp_path / "backend").read_bytes() == source.read_bytes()
