import importlib.util
import marshal
import sys
from pathlib import Path
import zlib

import pytest


ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("build_hot_update", ROOT / "tools" / "build-hot-update.py")
BUILD_HOT_UPDATE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BUILD_HOT_UPDATE)


def test_default_hot_update_floor_matches_current_baseline():
    assert BUILD_HOT_UPDATE.DEFAULT_HOT_UPDATE_MIN_DESKTOP_VERSION == "2.0.7"


def test_preserve_existing_files_cannot_weaken_legacy_bridge_contract(monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['build-hot-update.py', '--legacy-bridge', '--preserve-existing-files'])
    with pytest.raises(ValueError, match='旧版完整兼容检查点必须保留原清理合同'):
        BUILD_HOT_UPDATE.main()


def test_web_audit_detects_old_frontend_and_missing_assets(tmp_path):
    source, candidate = tmp_path/'source', tmp_path/'candidate'
    source.mkdir(); candidate.mkdir()
    (source/'workspace.js').write_text('inspector.hidden=true;', encoding='utf-8')
    (candidate/'workspace.js').write_text('properties:inspectorToggle', encoding='utf-8')
    (source/'shortcuts.js').write_text('new shortcuts', encoding='utf-8')
    (candidate/'old.js').write_text('obsolete', encoding='utf-8')
    audit = BUILD_HOT_UPDATE.audit_web_source(source, candidate)
    assert not audit['matches_source']
    assert audit['changed'] == ['workspace.js']
    assert audit['missing'] == ['shortcuts.js']
    assert audit['extra'] == ['old.js']


def test_web_audit_ignores_release_metadata_but_checks_script_content(tmp_path):
    source, candidate = tmp_path/'source', tmp_path/'candidate'
    source.mkdir(); candidate.mkdir()
    (source/'index.html').write_bytes(b'<script src="queue.js?v=source"></script>\r\n')
    (candidate/'index.html').write_bytes(b'<script src="queue.js?v=20261018232206"></script>\n')
    (source/'update-history.json').write_text('source history')
    (candidate/'update-history.json').write_text('merged release history')
    (source/'prototypes').mkdir()
    (source/'prototypes'/'demo.html').write_text('unpublished demo')
    assert BUILD_HOT_UPDATE.audit_web_source(source, candidate)['matches_source']
    (candidate/'index.html').write_bytes(b'<script src="old.js?v=20261018232206"></script>\n')
    assert BUILD_HOT_UPDATE.audit_web_source(source, candidate)['changed'] == ['index.html']


def test_publish_guard_rejects_a_release_that_skips_connected_clients():
    status = {"clients": [{"version": "2.0.1 / 20260921151023"}, {"version": "2.0.2/20260921154055"}]}
    BUILD_HOT_UPDATE.assert_active_client_compatibility(status, "2.0.1")
    with pytest.raises(ValueError, match="2.0.1"):
        BUILD_HOT_UPDATE.assert_active_client_compatibility(status, "2.0.2")


def test_web_audit_ignores_installer_js_cache_stamp_but_detects_real_changes(tmp_path):
    source, candidate = tmp_path/'source', tmp_path/'candidate'
    source.mkdir(); candidate.mkdir()
    original = 'const url="/static/canvas.html?id=1&v=2.0.10";const value=flag?v=1:v=2;'
    (source/'navigation.js').write_text(original, encoding='utf-8')
    stamped = original.replace('&v=2.0.10', '&v=2.0.11')
    (candidate/'navigation.js').write_text(stamped, encoding='utf-8')
    assert BUILD_HOT_UPDATE.audit_web_source(source, candidate)['matches_source']
    for changed in [stamped.replace('canvas.html', 'old.html'), stamped.replace('id=1', 'id=2'),
                    stamped.replace('flag?v=1', 'flag?v=9')]:
        (candidate/'navigation.js').write_text(changed, encoding='utf-8')
        assert BUILD_HOT_UPDATE.audit_web_source(source, candidate)['changed'] == ['navigation.js']


def test_try_on_depth_guard_rejects_overlay_missing_helpers():
    base = compile("async def prepare_universal_pose_depth(snapshot):\n    return snapshot\n", "main.py", "exec")
    overlay = "async def prepare_universal_pose_depth(snapshot):\n    return await render_try_on_depth('pose.png', {})\n"
    wrapper = compile(
        "import marshal as _m, zlib as _z\n"
        f"exec(_m.loads(_z.decompress({zlib.compress(marshal.dumps(base))!r})))\n"
        f"exec(compile({overlay!r}, 'main', 'exec'))\n",
        "main.py", "exec",
    )
    assert not BUILD_HOT_UPDATE.try_on_depth_helpers_available(wrapper)


def test_try_on_depth_guard_accepts_overlay_with_helpers():
    module = compile(
        "def adjust_try_on_depth(content, controls):\n    return content\n"
        "async def render_try_on_depth(path, settings):\n    return adjust_try_on_depth(b'x', {})\n"
        "async def prepare_universal_pose_depth(snapshot):\n    return await render_try_on_depth('pose.png', {})\n",
        "main.py", "exec",
    )
    assert BUILD_HOT_UPDATE.try_on_depth_helpers_available(module)


def test_guard_reads_original_routes_through_nested_hotfix_wrappers():
    base = compile("create_atlas_router = None\natlas_router = None\n", "main.py", "exec")
    code = base
    for _ in range(2):
        code = compile(
            f"import marshal,zlib\nexec(marshal.loads(zlib.decompress({zlib.compress(marshal.dumps(code))!r})))\n",
            "main.py", "exec")
    layers = BUILD_HOT_UPDATE.frozen_main_layers(code)
    assert any('create_atlas_router' in layer.co_names and 'atlas_router' in layer.co_names for layer in layers)


def test_atlas_guard_rejects_old_upload_only_sidecar():
    main = compile('create_atlas_router = None\natlas_router = None', 'main.py', 'exec')
    bridge = compile('create_router = None', 'bridge.py', 'exec')
    jobs = compile('upload_document = None', 'jobs.py', 'exec')
    layers = compile('', 'layers.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, bridge, jobs, layers)


def test_atlas_guard_accepts_current_sources_and_requires_mounted_layer_router():
    main = compile('create_atlas_router = None\natlas_router = None\ngenerate_atlas_provider_image = None', 'main.py', 'exec')
    modules = [compile((ROOT/'canvas_core/atlas'/name).read_text(encoding='utf-8'), name, 'exec')
               for name in ['shiyin_bridge.py','edit_jobs.py','layer_edits.py','local_edits.py']]
    assert BUILD_HOT_UPDATE.atlas_layers_available(main, *modules)
    old_layers = compile('\n'.join(name+' = None' for name in modules[2].co_names if name.isidentifier() and name!='preview_patch'), 'old_layers.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, modules[0], modules[1], old_layers, modules[3])
    old_jobs = compile('\n'.join(name+' = None' for name in modules[1].co_names if name.isidentifier() and name!='version_library_update'), 'old_jobs.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, modules[0], old_jobs, modules[2], modules[3])
    old_jobs = compile('\n'.join(name+' = None' for name in modules[1].co_names if name.isidentifier() and name!='reserve_automatic_activation'), 'old_jobs.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, modules[0], old_jobs, modules[2], modules[3])
    old_layers = compile('\n'.join(name+' = None' for name in modules[2].co_names if name.isidentifier() and name!='delete_layer'), 'old_layers.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, modules[0], modules[1], old_layers, modules[3])
    old_local = compile('\n'.join(name+' = None' for name in modules[3].co_names if name.isidentifier() and name!='restore_alignment_candidate'), 'old_local.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, modules[0], modules[1], modules[2], old_local)
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, *modules[:3])
    old_main = compile('create_atlas_router = None\natlas_router = None', 'main.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(old_main, *modules)
    modules[0] = compile('create_router = None', 'bridge.py', 'exec')
    assert not BUILD_HOT_UPDATE.atlas_layers_available(main, *modules)
