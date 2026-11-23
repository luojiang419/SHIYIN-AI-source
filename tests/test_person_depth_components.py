from __future__ import annotations

import ast
import hashlib
import io
import json
import sys
import tempfile
import zipfile
from pathlib import Path
from unittest.mock import patch

import pytest
import requests

from canvas_core.person_depth_client import PersonDepthWorkerClient, PersonDepthWorkerError
from canvas_core.person_depth_components import (
    PersonDepthComponentManager,
    PersonDepthComponentUnavailable,
    windows_system_proxies,
)


def make_archive(*, unsafe: bool = False) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as bundle:
        bundle.writestr("../outside.txt" if unsafe else "runtime/person-depth-worker.exe", b"worker")
        bundle.writestr("models/depth-anything-v2-large/config.json", b"{}")
        bundle.writestr("models/birefnet/config.json", b"{}")
    return buffer.getvalue()


def make_archive_with_files(files: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as bundle:
        for name, content in files.items():
            bundle.writestr(name, content)
    return buffer.getvalue()


def make_manifest(archive: bytes, *, enabled: bool = True) -> dict[str, object]:
    return {
        "schema_version": 1,
        "component": "person-depth",
        "version": "1.0.0-test",
        "enabled": enabled,
        "message": "release pending",
        "command": ["runtime/person-depth-worker.exe"],
        "required_paths": [
            "runtime/person-depth-worker.exe",
            "models/depth-anything-v2-large/config.json",
            "models/birefnet/config.json",
        ],
        "packages": [
            {
                "id": "bundle",
                "size": len(archive),
                "sha256": hashlib.sha256(archive).hexdigest(),
                "domestic_url": "domestic://bundle",
                "official_url": "official://bundle",
            }
        ],
    }


def test_configured_lan_is_tried_before_public_fallback():
    with tempfile.TemporaryDirectory() as tmp:
        manager = PersonDepthComponentManager(Path(tmp), manifest=make_manifest(make_archive()))
        manager.set_lan_source("http://127.0.0.1:3011")
        attempts = []

        def lan_failure():
            attempts.append("lan")
            raise RuntimeError("连接失败")

        def public_download(*_args):
            attempts.append("public")
            return []
        with patch.object(manager, "_download_lan_files", side_effect=lan_failure), \
                patch.object(manager, "_download_packages", side_effect=public_download), \
                patch.object(manager, "_install_archives"), patch.object(manager, "_mark_ready"):
            assert manager._download_and_install() is True
        assert attempts == ["lan", "public"]
        assert manager.status()["attempts"][0]["source"] == "局域网服务器"


def test_pending_manifest_never_starts_network_install():
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest={
                "schema_version": 1,
                "component": "person-depth",
                "version": "1.0.0",
                "enabled": False,
                "message": "发布清单尚未配置",
                "command": ["runtime/person-depth-worker.exe"],
                "required_paths": [],
                "packages": [],
            },
        )
        assert manager.start_background() is False
        assert manager.public_status()["state"] == "unavailable"
        assert manager.public_status()["install_available"] is False
        assert "发布清单" in str(manager.public_status()["message"])


def test_domestic_archive_is_verified_smoked_and_atomically_activated():
    archive = make_archive()
    smoke_calls = []
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest=make_manifest(archive),
            proxy_provider=lambda: {},
            smoke_runner=lambda command, root: smoke_calls.append((list(command), root)),
        )

        def fake_download(url, target, *_args):
            assert url == "domestic://bundle"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive)

        with patch.object(manager, "_download_url", side_effect=fake_download):
            assert manager.ensure_now() is True
        installation = manager.installation_path()
        assert installation is not None
        assert (installation / "runtime/person-depth-worker.exe").read_bytes() == b"worker"
        assert manager.worker_command()[0].endswith("runtime\\person-depth-worker.exe")
        assert smoke_calls and smoke_calls[0][1].parent == manager.staging_root
        assert manager.public_status()["state"] == "ready"
        assert manager.public_status()["progress"] == 1.0


def test_domestic_parts_reassemble_original_archive():
    archive = make_archive()
    pieces = (archive[:len(archive) // 2], archive[len(archive) // 2:])
    manifest = make_manifest(archive)
    manifest["packages"][0]["domestic_url"] = ""
    manifest["packages"][0]["domestic_parts"] = [
        {"id": f"part-{index}", "size": len(content), "sha256": hashlib.sha256(content).hexdigest(),
         "domestic_url": f"domestic://part-{index}"}
        for index, content in enumerate(pieces, start=1)
    ]
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root), manifest=manifest, proxy_provider=lambda: {},
            smoke_runner=lambda _command, _root: None,
        )
        def fake_download(url, target, *_args):
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(pieces[int(url[-1]) - 1])
        with patch.object(manager, "_download_url", side_effect=fake_download):
            assert manager.ensure_now() is True
        assert manager.installation_path().joinpath("runtime/person-depth-worker.exe").read_bytes() == b"worker"
        assert manager.status()["source_label"] == "国内源直连"
        assert not list(manager.download_root.rglob("*.bin"))


def test_invalid_domestic_parts_fall_back_to_original_official_archive():
    archive = make_archive()
    manifest = make_manifest(archive)
    manifest["packages"][0]["domestic_url"] = ""
    manifest["packages"][0]["domestic_parts"] = [{
        "id": "part-1", "size": len(archive), "sha256": hashlib.sha256(archive).hexdigest(),
        "domestic_url": "domestic://part-1",
    }]
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root), manifest=manifest, proxy_provider=lambda: {},
            smoke_runner=lambda _command, _root: None, sleep=lambda _delay: None,
        )
        def fake_download(url, target, *_args):
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"invalid" if url.startswith("domestic:") else archive)
        with patch.object(manager, "_download_url", side_effect=fake_download):
            assert manager.ensure_now() is True
        assert manager.status()["source_label"] == "官方源直连"
        assert manager.installation_path() is not None


def test_local_candidate_install_persists_manifest_and_survives_reload():
    archive = make_archive()
    smoke_calls = []
    with tempfile.TemporaryDirectory() as temp_root:
        root = Path(temp_root)
        archive_path = root / "candidate.zip"
        archive_path.write_bytes(archive)
        component_root = root / "component"
        manager = PersonDepthComponentManager(
            component_root,
            manifest=make_manifest(archive, enabled=False),
            smoke_runner=lambda command, install_root: smoke_calls.append((list(command), install_root)),
        )

        assert manager.install_local_archives({"bundle": archive_path}) is True
        assert manager.local_manifest_path.is_file()
        assert manager.public_status()["state"] == "ready"
        assert manager.public_status()["source_label"] == "本机私有候选包"
        assert smoke_calls

        reloaded = PersonDepthComponentManager(component_root, smoke_runner=lambda _command, _root: None)
        assert reloaded.manifest_path == manager.local_manifest_path
        assert reloaded.public_status()["ready"] is True
        assert reloaded.worker_command()[0].endswith("runtime\\person-depth-worker.exe")


def test_local_candidate_install_rejects_incomplete_package_set():
    archive = make_archive()
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest=make_manifest(archive, enabled=False),
            smoke_runner=lambda _command, _root: None,
        )
        with pytest.raises(PersonDepthComponentUnavailable, match="本地候选包不完整"):
            manager.install_local_archives({})


def test_domestic_failure_falls_back_to_official_source():
    archive = make_archive()
    calls = []
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest=make_manifest(archive),
            proxy_provider=lambda: {},
            smoke_runner=lambda _command, _root: None,
        )

        def fake_download(url, target, *_args):
            calls.append(url)
            if url.startswith("domestic:"):
                raise RuntimeError("mirror unavailable")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive)

        with patch.object(manager, "_download_url", side_effect=fake_download):
            assert manager.ensure_now() is True
        assert calls == ["domestic://bundle", "official://bundle"]
        assert manager.public_status()["source_label"] == "官方源直连"


def test_official_download_prefers_detected_system_proxy():
    archive = make_archive()
    manifest = make_manifest(archive)
    manifest["packages"][0]["domestic_url"] = ""
    calls = []
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest=manifest,
            proxy_provider=lambda: {"http": "http://127.0.0.1:7890", "https": "http://127.0.0.1:7890"},
            smoke_runner=lambda _command, _root: None,
            sleep=lambda _delay: None,
        )

        def fake_download(_url, target, _spec, proxies, *_args):
            calls.append(dict(proxies or {}))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive)

        with patch.object(manager, "_download_url", side_effect=fake_download):
            assert manager.ensure_now() is True
        assert calls == [{"http": "http://127.0.0.1:7890", "https": "http://127.0.0.1:7890"}]
        assert manager.public_status()["source_label"] == "官方源（系统代理）"


def test_windows_system_proxy_discovery_keeps_http_and_https_only():
    with patch(
        "canvas_core.person_depth_components.urllib.request.getproxies",
        return_value={"http": "http://127.0.0.1:7890", "https": "http://127.0.0.1:7890", "no": "localhost"},
    ):
        assert windows_system_proxies() == {
            "http": "http://127.0.0.1:7890",
            "https": "http://127.0.0.1:7890",
        }


def test_transient_failure_retries_same_package_without_deleting_partial_file():
    archive = make_archive()
    calls = []
    delays = []
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest=make_manifest(archive),
            proxy_provider=lambda: {},
            smoke_runner=lambda _command, _root: None,
            sleep=delays.append,
        )

        def flaky_download(_url, target, _spec, *_args):
            partial = target.with_name(f"{target.name}.part")
            partial.parent.mkdir(parents=True, exist_ok=True)
            calls.append(partial.stat().st_size if partial.exists() else 0)
            if len(calls) == 1:
                partial.write_bytes(archive[:17])
                raise requests.ConnectionError("proxy connection interrupted")
            assert partial.read_bytes() == archive[:17]
            partial.write_bytes(archive)
            partial.replace(target)

        with patch.object(manager, "_download_url", side_effect=flaky_download):
            assert manager.ensure_now() is True
        assert calls == [0, 17]
        assert delays == [2.0]


def test_non_retryable_http_error_falls_back_without_repeating_route():
    archive = make_archive()
    calls = []
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root), manifest=make_manifest(archive), proxy_provider=lambda: {},
            smoke_runner=lambda _command, _root: None, sleep=lambda _delay: None,
        )

        def fake_download(url, target, *_args):
            calls.append(url)
            if url.startswith("domestic:"):
                response = requests.Response()
                response.status_code = 404
                raise requests.HTTPError("not found", response=response)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive)

        with patch.object(manager, "_download_url", side_effect=fake_download):
            assert manager.ensure_now() is True
        assert calls == ["domestic://bundle", "official://bundle"]


def test_invalid_content_range_is_rejected_and_partial_is_removed():
    archive = make_archive()
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(Path(temp_root), manifest=make_manifest(archive))
        spec = manager.specs[0]
        target = Path(temp_root) / "bundle.zip"
        partial = target.with_name("bundle.zip.part")
        partial.write_bytes(archive[:10])

        class FakeResponse:
            status_code = 206
            headers = {"Content-Range": "bytes 0-9/100"}

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def raise_for_status(self):
                return None

        class FakeSession:
            def get(self, *_args, **_kwargs):
                return FakeResponse()

            def close(self):
                return None

        with patch.object(manager, "_new_session", return_value=FakeSession()):
            with pytest.raises(PersonDepthComponentUnavailable, match="无效断点范围"):
                manager._download_url(
                    "https://example.test/bundle.zip", target, spec, None,
                    "测试源", 0, spec.size,
                )
        assert not partial.exists()


def test_split_packages_are_downloaded_and_merged_before_activation():
    archives = {
        "runtime-001": make_archive_with_files({"runtime/person-depth-worker.exe": b"worker"}),
        "runtime-002": make_archive_with_files({"runtime/_internal/torch_cuda.dll": b"cuda"}),
        "models": make_archive_with_files(
            {
                "models/depth-anything-v2-large/config.json": b"{}",
                "models/birefnet/config.json": b"{}",
            }
        ),
    }
    manifest = {
        "schema_version": 1,
        "component": "person-depth",
        "version": "1.0.0-split-test",
        "enabled": True,
        "command": ["runtime/person-depth-worker.exe"],
        "required_paths": [
            "runtime/person-depth-worker.exe",
            "runtime/_internal/torch_cuda.dll",
            "models/depth-anything-v2-large/config.json",
            "models/birefnet/config.json",
        ],
        "packages": [
            {
                "id": package_id,
                "size": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
                "domestic_url": f"memory://{package_id}",
                "official_url": "",
            }
            for package_id, content in archives.items()
        ],
    }
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest=manifest,
            proxy_provider=lambda: {},
            smoke_runner=lambda _command, _root: None,
        )

        def fake_download(url, target, *_args):
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archives[url.removeprefix("memory://")])

        with patch.object(manager, "_download_url", side_effect=fake_download):
            assert manager.ensure_now() is True
        installation = manager.installation_path()
        assert installation is not None
        assert (installation / "runtime/person-depth-worker.exe").read_bytes() == b"worker"
        assert (installation / "runtime/_internal/torch_cuda.dll").read_bytes() == b"cuda"
        assert manager.public_status()["downloaded_bytes"] == sum(map(len, archives.values()))


def test_zip_path_traversal_is_rejected_before_activation():
    archive = make_archive(unsafe=True)
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(
            Path(temp_root),
            manifest=make_manifest(archive),
            proxy_provider=lambda: {},
            smoke_runner=lambda _command, _root: None,
        )
        target = Path(temp_root) / "unsafe.zip"
        target.write_bytes(archive)
        with pytest.raises(PersonDepthComponentUnavailable, match="不安全路径"):
            manager._safe_extract(target, Path(temp_root) / "staging")
        assert not (Path(temp_root).parent / "outside.txt").exists()


def test_public_status_hides_local_paths_and_attempt_details():
    archive = make_archive()
    with tempfile.TemporaryDirectory() as temp_root:
        manager = PersonDepthComponentManager(Path(temp_root), manifest=make_manifest(archive))
        public = manager.public_status()
        assert public["consent_required"] is False
        for private_key in ("component_root", "manifest_path", "attempts", "license_notice", "error"):
            assert private_key not in public


def test_worker_client_uses_persistent_ndjson_protocol_with_unicode_temp_path(monkeypatch):
    # 本测试验证合成worker协议，不允许源码环境把命令替换为真实模型worker。
    monkeypatch.setattr(PersonDepthWorkerClient, "_source_worker_command", staticmethod(lambda root: None))
    script_source = """
import json, shutil, sys
for line in sys.stdin:
    request = json.loads(line)
    if request.get('op') == 'shutdown':
        break
    if request.get('op') == 'hello':
        response = {'id': request['id'], 'ok': True, 'protocol_version': 1}
    else:
        shutil.copyfile(request['input'], request['output'])
        response = {'id': request['id'], 'ok': True, 'width': 2, 'height': 3, 'bit_depth': request['bit_depth']}
    print(json.dumps(response), flush=True)
"""
    with tempfile.TemporaryDirectory(prefix="人物深度-") as temp_root:
        root = Path(temp_root)
        script = root / "fake_worker.py"
        script.write_text(script_source, encoding="utf-8")

        class FakeManager:
            def worker_command(self):
                return [sys.executable, str(script)]

            def installation_path(self):
                return root

        monkeypatch.setattr(tempfile, "tempdir", str(root))
        client = PersonDepthWorkerClient(FakeManager(), timeout=5)
        try:
            result = client.estimate(b"fake-png", bit_depth=16)
        finally:
            client.close()
        assert result.content == b"fake-png"
        assert (result.width, result.height, result.bit_depth) == (2, 3, 16)


@pytest.mark.parametrize("failure", ["error", "timeout"])
def test_worker_failure_does_not_poison_later_portrait_requests(tmp_path, monkeypatch, failure):
    monkeypatch.setattr(PersonDepthWorkerClient, "_source_worker_command", staticmethod(lambda root: None))
    script = tmp_path / "worker.py"
    script.write_text('''
import json, pathlib, shutil, sys, time
failed = False
marker = pathlib.Path("first-load-failed")
for line in sys.stdin:
    request = json.loads(line)
    if request["op"] == "shutdown": break
    response = {"id": request["id"], "ok": True, "protocol_version": 1}
    if request["op"] == "estimate":
        if not marker.exists():
            marker.touch()
            failed = True
        if failed:
            if sys.argv[1] == "timeout": time.sleep(10)
            response.update(ok=False, error="model initialization failed")
        else:
            shutil.copyfile(request["input"], request["output"])
            response.update(width=2, height=3, bit_depth=8)
    print(json.dumps(response), flush=True)
''', encoding="utf-8")

    class Manager:
        def installation_path(self): return tmp_path
        def worker_command(self): return [sys.executable, str(script), failure]

    client = PersonDepthWorkerClient(Manager(), timeout=0.3)
    try:
        with pytest.raises(PersonDepthWorkerError, match="initialization failed|响应超时"):
            client.estimate(b"image")
        assert client._process is None
        assert client.estimate(b"image").content == b"image"
    finally:
        client.close()


def test_worker_client_prereads_weights_only_when_worker_must_load_models(tmp_path, monkeypatch):
    from canvas_core import person_depth_client

    monkeypatch.setattr(PersonDepthWorkerClient, "_source_worker_command", staticmethod(lambda root: None))
    script = tmp_path / "worker.py"
    script.write_text('''
import json, shutil, sys
for line in sys.stdin:
    request = json.loads(line)
    if request["op"] == "shutdown": break
    response = {"id": request["id"], "ok": True, "protocol_version": 1}
    if request["op"] == "estimate":
        shutil.copyfile(request["input"], request["output"])
        response.update(width=2, height=3, bit_depth=8)
    print(json.dumps(response), flush=True)
''', encoding="utf-8")
    weights = tmp_path / "models" / "depth" / "model.safetensors"
    weights.parent.mkdir(parents=True)
    weights.write_bytes(b"weights")
    warmed = []
    monkeypatch.setattr(PersonDepthWorkerClient, "_warm_files",
                        staticmethod(lambda paths: warmed.append([path.name for path in paths])))

    class Manager:
        def installation_path(self): return tmp_path
        def worker_command(self): return [sys.executable, str(script)]

    client = PersonDepthWorkerClient(Manager(), timeout=5)
    try:
        assert client.estimate(b"first").content == b"first"
        # 新进程首个请求必定加载权重；源码解释器不在组件内，不预读组件外文件。
        assert warmed == [["model.safetensors"]]
        assert client.estimate(b"resident").content == b"resident"
        assert len(warmed) == 1
        client._last_model_use -= person_depth_client.PERSON_DEPTH_MODEL_RELOAD_IDLE_SECONDS + 1
        assert client.estimate(b"reload").content == b"reload"
        assert warmed == [["model.safetensors"], ["model.safetensors"]]
    finally:
        client.close()


def test_new_worker_preread_covers_launched_runtime_and_models_only(tmp_path, monkeypatch):
    runtime = tmp_path / "runtime"
    library = runtime / "_internal" / "torch" / "lib"
    library.mkdir(parents=True)
    launched = runtime / "person-depth-worker-512-vram.exe"
    launched.write_bytes(b"launched")
    (runtime / "person-depth-worker.exe").write_bytes(b"unused original")
    (library / "torch_cuda.dll").write_bytes(b"dll")
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "model.safetensors").write_bytes(b"weights")
    seen = []
    monkeypatch.setattr(PersonDepthWorkerClient, "_warm_files", staticmethod(seen.extend))

    PersonDepthWorkerClient(component_manager=None)._warm_for_new_process(tmp_path, [str(launched), "--stdio"])

    root = tmp_path.resolve()
    assert {path.resolve().relative_to(root).as_posix() for path in seen} == {
        "runtime/person-depth-worker-512-vram.exe",
        "runtime/_internal/torch/lib/torch_cuda.dll",
        "models/model.safetensors",
    }


def test_preread_skips_unreadable_files_without_changing_worker_errors(tmp_path):
    present = tmp_path / "weights.bin"
    present.write_bytes(b"x" * 1024)
    PersonDepthWorkerClient._warm_files([tmp_path / "missing.bin", present, tmp_path])


def test_worker_exit_reports_failure_without_waiting_for_inference_timeout(tmp_path, monkeypatch):
    import time

    monkeypatch.setattr(PersonDepthWorkerClient, "_source_worker_command", staticmethod(lambda root: None))
    script = tmp_path / "worker.py"
    script.write_text('''
import json, sys
request = json.loads(sys.stdin.readline())
print(json.dumps({"id": request["id"], "ok": True, "protocol_version": 1}), flush=True)
sys.stdin.readline()
print("worker initialization crashed", file=sys.stderr, flush=True)
sys.exit(1)
''', encoding="utf-8")

    class Manager:
        def installation_path(self): return tmp_path
        def worker_command(self): return [sys.executable, str(script)]

    client = PersonDepthWorkerClient(Manager(), timeout=4)
    started = time.monotonic()
    try:
        with pytest.raises(PersonDepthWorkerError, match="退出|crashed"):
            client.estimate(b"image")
        assert time.monotonic() - started < 3
    finally:
        client.close()


def test_backend_exposes_person_depth_contract_without_replacing_fast_depth():
    root = Path(__file__).resolve().parents[1]
    main = (root / "main.py").read_text(encoding="utf-8")
    spec = (root / "installer/pyinstaller/canvas-backend.spec").read_text(encoding="utf-8")
    installer = (root / "tools/build-installer.ps1").read_text(encoding="utf-8")
    assert '@app.get("/api/person-depth/component/status")' in main
    assert '@app.post("/api/person-depth/component/install", status_code=202)' in main
    assert '@app.post("/api/person-depth/component/retry", status_code=202)' in main
    assert '@app.post("/api/person-depth/estimate")' in main
    assert '@app.post("/api/depth/estimate")' in main
    analysis = next(node for node in ast.walk(ast.parse(spec))
                    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                    and node.func.id == "Analysis")
    # spec 同时包含动态 metadata 展开；本地资源以项目绝对路径交给 PyInstaller。
    datas_node = next(item.value for item in analysis.keywords if item.arg == "datas")
    datas = [eval(compile(ast.Expression(item), "<spec-data>", "eval"),
                  {"__builtins__": {}, "str": str, "project_root": root})
             for item in datas_node.elts if isinstance(item, ast.Tuple)]
    assert (str(root / "canvas_core/person_depth_manifest.json"), "canvas_core") in datas
    assert '"torch"' in spec and '"transformers"' in spec
    assert "person_depth_manifest.json" in installer
    assert "personDepthManifest.enabled" in installer
    assert "maybeAutoInstallPersonDepth" in installer


def test_builtin_manifest_is_a_downloadable_split_release():
    root = Path(__file__).resolve().parents[1]
    manifest = json.loads((root / "canvas_core/person_depth_manifest.json").read_text(encoding="utf-8"))
    packages = manifest.get("packages") or []
    if not manifest.get("enabled"):
        pytest.skip("正式组件发布后由发布脚本启用内置 manifest")
    assert manifest["release_status"] == "released"
    assert len(packages) >= 3
    assert sum(str(package["id"]).startswith("runtime-windows-x64-") for package in packages) >= 2
    assert all(0 < int(package["size"]) < 2_000_000_000 for package in packages)
    assert all(len(str(package["sha256"])) == 64 for package in packages)
    assert all(str(package["official_url"]).startswith("https://github.com/") for package in packages)


def test_component_release_script_enforces_verified_prerelease_assets():
    root = Path(__file__).resolve().parents[1]
    script = (root / "tools/publish-person-depth-component.ps1").read_text(encoding="utf-8")
    assert "Package exceeds the GitHub safe asset limit" in script
    assert "Get-FileHash -LiteralPath $asset -Algorithm SHA256" in script
    assert "gh release create $tag" in script and "--draft" in script
    assert "gh release edit $tag" in script and "--prerelease" in script
    assert "Remote package verification failed" in script
    assert "Remote package digest verification failed" in script
    assert "$candidate.enabled = $true" in script
    assert "model weights are redistributed unchanged" in script
