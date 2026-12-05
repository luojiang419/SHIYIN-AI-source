import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_macos_tauri_config_builds_app_bundle():
    config = json.loads((ROOT / "src-tauri/tauri.macos.conf.json").read_text(encoding="utf-8"))
    assert config["bundle"]["active"] is True
    assert config["bundle"]["targets"] == ["app"]
    assert config["bundle"]["macOS"]["minimumSystemVersion"] == "12.0"


def test_macos_build_packages_same_web_skills_and_backend():
    script = (ROOT / "tools/build-macos.sh").read_text(encoding="utf-8")
    for contract in (
        "installer/pyinstaller/lw-canvas-backend.spec", "cp -R static", "cp -R skills",
        "prepare-kling-runtime.py", "seedance-2.5/SKILL.md",
        "smoke-macos-bundle.py", "codesign --verify", "hdiutil create",
    ):
        assert contract in script

    smoke = (ROOT / "tools/smoke-macos-bundle.py").read_text(encoding="utf-8")
    assert "HTTPCookieProcessor" in smoke
    assert "/api/auth/bootstrap" in smoke
    assert "/api/runtime/info" in smoke
    assert "/api/version" not in smoke
    assert 'cookie.name == "canvas_desktop_account_session"' in smoke
    assert "/api/account/register" in smoke
    assert '["open", "-n", "-W", "--env", f"CANVAS_DATA_DIR={data_root}", str(app)]' in smoke
    assert '"desktop": "ok"' in smoke
    assert "Desktop backend did not stop after its parent exited" in smoke


def test_macos_workflow_is_public_artifact_only_and_dual_architecture():
    workflow = (ROOT / ".github/workflows/build-macos.yml").read_text(encoding="utf-8")
    assert "macos-15-intel" in workflow and "macos-15" in workflow
    assert "Apple-Silicon" in workflow and "Intel" in workflow
    assert "actions/upload-artifact@v7" in workflow
    assert "actions/checkout@v5" in workflow
    assert "actions/setup-python@v6" in workflow
    assert "actions/setup-node@v5" in workflow
    assert "actions/cache@v6" in workflow
    assert "secrets." not in workflow
    assert "workflow_dispatch:" in workflow
    assert "full_build:" in workflow
    assert "inputs.full_build == true" in workflow


def test_desktop_runtime_has_platform_specific_updater_and_bundle_paths():
    source = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    mac_updater = (ROOT / "src-tauri/src/updater_macos.rs").read_text(encoding="utf-8")
    assert '#[path = "updater_macos.rs"]' in source
    assert 'join("Resources")' in source
    assert '"Application Support"' in source
    assert '"lw-canvas-backend.exe"' in source and '"lw-canvas-backend"' in source
    assert "macOS 暂不支持应用内自动替换" in mac_updater
