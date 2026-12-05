"""默认热更新构建：只编译发生变化的组件，不运行全量安装器。"""
import argparse
import hashlib
import json
import marshal
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import types
import urllib.request
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from distribution.service import atomic_json, digest, DEFAULT_DATA
from distribution.update_compatibility import assert_legacy_bridge, LEGACY_HOT_UPDATE_MIN_DESKTOP_VERSION
from tools.update_history import make_record, stage_record, commit_record

DEFAULT_HOT_UPDATE_MIN_DESKTOP_VERSION = '2.0.7'


def audit_web_source(source, candidate):
    """核对实际打包前端，忽略发布缓存号、文本换行和单独合并的版本历史。"""
    def inventory(root):
        return {p.relative_to(root).as_posix(): p for p in root.rglob('*')
                if p.is_file() and 'prototypes' not in p.relative_to(root).parts
                and not p.relative_to(root).as_posix().startswith('assets/pose-gallery/library/')
                and not p.relative_to(root).as_posix().startswith('tutorial/assets/videos/')
                and p.relative_to(root).as_posix() not in {'update-history.json', 'tutorial/shiyin-tutorial.zip'}}

    def content(path):
        data = path.read_bytes()
        if path.suffix in {'.html', '.js', '.css', '.json', '.svg'}:
            data = data.replace(b'\r\n', b'\n')
        if path.suffix == '.html':
            data = re.sub(rb'([?&]v=)[^\s\"\'&<>]+', rb'\1VERSION', data)
        elif path.suffix == '.js':
            # 与安装器的 stamp-web-cache-version.mjs 使用同一 URL 范围，
            # 只忽略静态资源缓存号，不掩盖业务参数或压缩后的条件表达式。
            data = re.sub(rb'(["\'`][^"\'`]*\/static\/[^"\'`]*[?&])v=[0-9A-Za-z._-]+', rb'\1v=VERSION', data)
        return data

    sources, targets = inventory(source), inventory(candidate)
    changed = sorted(name for name in sources.keys() & targets.keys()
                     if content(sources[name]) != content(targets[name]))
    missing, extra = sorted(sources.keys() - targets.keys()), sorted(targets.keys() - sources.keys())
    return {'matches_source': not (changed or missing or extra), 'changed': changed,
            'missing': missing, 'extra': extra, 'source_files': len(sources)}


def version_tuple(value):
    if not re.fullmatch(r'\d+\.\d+\.\d+', value):
        raise ValueError('桌面版本格式无效')
    return tuple(map(int, value.split('.')))


def assert_active_client_compatibility(status, minimum_version):
    minimum = version_tuple(minimum_version)
    incompatible = []
    for client in status.get('clients', []):
        desktop = str(client.get('version') or '').split('/', 1)[0].strip()
        if re.fullmatch(r'\d+\.\d+\.\d+', desktop) and version_tuple(desktop) < minimum:
            incompatible.append(desktop)
    if incompatible:
        versions = ', '.join(sorted(set(incompatible)))
        raise ValueError(f'已联网客户端仍使用 {versions}，不能发布最低桌面版本为 {minimum_version} 的热更新；请先发布兼容更新或显式声明不兼容升级。')


def distribution_status(admin_port, token):
    request = urllib.request.Request(
        f'http://127.0.0.1:{admin_port}/api/status',
        headers={'Authorization': 'Bearer ' + token},
    )
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=15) as response:
        return json.load(response)


def fingerprint(paths):
    h = hashlib.sha256()
    for path in sorted(set(paths)):
        if path.is_file() and '__pycache__' not in path.parts:
            h.update(str(path.relative_to(ROOT)).encode()); h.update(path.read_bytes())
    return h.hexdigest()


def run(command):
    subprocess.run(command, cwd=ROOT, check=True)


def backend_supports_current_topaz_models(executable):
    """Reject cached sidecars that still search only the legacy Topaz Video AI path."""
    if not executable.is_file():
        return False
    try:
        from PyInstaller.archive.readers import CArchiveReader
        archive = CArchiveReader(str(executable)).open_embedded_archive('PYZ.pyz')
        module = archive.extract('canvas_core.topaz_video')
        candidate = next(
            item for item in module.co_consts
            if hasattr(item, 'co_name') and item.co_name == 'candidate_topaz_model_dirs'
        )
        return 'TOPAZ_CURRENT_PRODUCT_DIR' in candidate.co_names
    except (OSError, AttributeError, KeyError, StopIteration, ValueError):
        return False


def backend_supports_atlas_routes(executable):
    """防止新的图层前端配上只支持旧 Atlas 接口的 sidecar。"""
    if not executable.is_file():
        return False
    try:
        from PyInstaller.archive.readers import CArchiveReader
        archive = CArchiveReader(str(executable)).open_embedded_archive('PYZ.pyz')
        main_module = archive.extract('main')
        bridge = archive.extract('canvas_core.atlas.shiyin_bridge')
        jobs = archive.extract('canvas_core.atlas.edit_jobs')
        layers = archive.extract('canvas_core.atlas.layer_edits')
        local = archive.extract('canvas_core.atlas.local_edits')
        return atlas_layers_available(main_module, bridge, jobs, layers, local)
    except (OSError, AttributeError, KeyError, ValueError):
        return False


def atlas_layers_available(main_module, bridge, jobs, layers, local=None):
    factory = next((value for value in bridge.co_consts if isinstance(value, types.CodeType) and value.co_name == 'create_router'), None)
    return (
        any({'create_atlas_router', 'atlas_router', 'generate_atlas_provider_image'}.issubset(layer.co_names)
            for layer in frozen_main_layers(main_module))
        and {'create_router', 'layers_router'}.issubset(bridge.co_names)
        and factory is not None and {'image_readiness', 'generate_image'}.issubset(factory.co_varnames)
        and {'upload_document', 'run_group', 'cancel_job', 'version_library_get', 'version_library_update', 'reserve_automatic_activation'}.issubset(jobs.co_names)
        and {'update_layers', 'apply_many', 'upload_mask', 'import_result', 'ingest_job', 'preview_patch', 'delete_layer', 'activation_layers'}.issubset(layers.co_names)
        and 'alignment_diagnostic' in jobs.co_names
        and local is not None and {'review_candidate', 'restore_alignment_candidate', 'ALIGNMENT_POLICY', 'activate_generated'}.issubset(local.co_names)
    )


def frozen_main_layers(main_module):
    """读取常规 main，或定向热修包装器中的原 main 与覆盖函数。"""
    layers = [main_module]
    for value in main_module.co_consts:
        if isinstance(value, bytes):
            try:
                original = marshal.loads(zlib.decompress(value))
            except (ValueError, TypeError, zlib.error):
                continue
            if hasattr(original, 'co_consts') and original.co_filename == 'main.py':
                layers[0:0] = frozen_main_layers(original)
        elif isinstance(value, str) and 'def prepare_universal_pose_depth(' in value:
            layers.append(compile(value, 'main.py', 'exec'))
    return layers


def try_on_depth_helpers_available(main_module):
    layers = frozen_main_layers(main_module)
    functions = {}
    for layer in layers:
        functions.update({value.co_name: value for value in layer.co_consts if hasattr(value, 'co_name')})
    prepare = functions.get('prepare_universal_pose_depth')
    if prepare is None or 'render_try_on_depth' not in prepare.co_names:
        return False
    local = {value.co_name: value for value in prepare.co_consts if hasattr(value, 'co_name')}
    render = local.get('render_try_on_depth') or functions.get('render_try_on_depth')
    return bool(render and ('adjust_try_on_depth' in local or 'adjust_try_on_depth' in functions))


def backend_supports_try_on_depth(executable):
    if not executable.is_file():
        return False
    try:
        from PyInstaller.archive.readers import CArchiveReader
        archive = CArchiveReader(str(executable)).open_embedded_archive('PYZ.pyz')
        return try_on_depth_helpers_available(archive.extract('main'))
    except (OSError, AttributeError, KeyError, ValueError, SyntaxError):
        return False


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--version', default=time.strftime('%Y%m%d%H%M%S'))
    parser.add_argument('--notes', default='局域网热更新：功能优化与问题修复')
    parser.add_argument('--publish', action='store_true')
    parser.add_argument('--web-only', action='store_true')
    parser.add_argument('--preserve-existing-files', action='store_true', help='修复旧更新器的过渡发布：完整替换清单内文件，保留清单外本地应用资源')
    parser.add_argument('--legacy-bridge', action='store_true', help='发布2.0.x可直接应用的完整兼容检查点，不构建安装器')
    parser.add_argument('--backend-dir', type=Path, help='使用已验证的后端目录打包，不重新构建后端')
    parser.add_argument('--desktop-exe', type=Path, help='使用已发布的桌面宿主，不重新编译')
    parser.add_argument('--web-dir', type=Path, help='使用已发布的完整前端目录作为底稿')
    parser.add_argument('--skills-dir', type=Path, help='兼容检查点使用全量安装暂存目录中的完整内置规则')
    parser.add_argument('--allow-web-source-drift', metavar='REASON', help='定向发布时明确说明保留前端源码差异的原因；默认拒绝漏发')
    parser.add_argument('--web-base-version', help='使用已构建版本作为静态文件底包')
    parser.add_argument('--web-overlay', action='append', default=[], help='从 static/ 覆盖到底包的相对路径，可重复')
    parser.add_argument('--skill-overlay', action='append', default=[], help='从 skills/ 添加指定内置规则文件，不清理其他规则，可重复')
    parser.add_argument('--bootstrap', action='store_true', help='只发布兼容旧客户端的桌面更新器')
    parser.add_argument('--updater-only', action='store_true', help='发布新版客户端可用的更新器修复小包')
    parser.add_argument('--allow-incompatible-clients', action='store_true', help='允许高于已联网客户端宿主版本的不兼容升级')
    parser.add_argument('--admin-port', type=int, default=3013)
    parser.add_argument(
        '--min-desktop-version',
        default=DEFAULT_HOT_UPDATE_MIN_DESKTOP_VERSION,
        help='可应用此热更新的最低桌面宿主版本',
    )
    args=parser.parse_args()
    if args.preserve_existing_files and args.legacy_bridge:
        raise ValueError('旧版完整兼容检查点必须保留原清理合同，不能使用 --preserve-existing-files')
    if args.legacy_bridge:
        if args.web_only or args.bootstrap or args.updater_only:
            raise ValueError('旧版兼容检查点不能使用纯前端或旧引导发布模式')
        args.min_desktop_version = LEGACY_HOT_UPDATE_MIN_DESKTOP_VERSION
    if len(args.version)!=14 or not args.version.isdigit(): raise ValueError('热更新版本需14位时间戳')
    version_tuple(args.min_desktop_version)
    if args.skill_overlay and (args.web_only or args.bootstrap or args.updater_only):
        raise ValueError('内置规则更新需随含后端的正常热更新发布')
    if args.skills_dir and (not args.legacy_bridge or args.skill_overlay or not args.skills_dir.is_dir()):
        raise ValueError('--skills-dir 仅用于完整兼容检查点，且不能与 --skill-overlay 混用')
    for value in args.skill_overlay:
        relative = Path(value)
        if relative.is_absolute() or '..' in relative.parts or not (ROOT/'skills'/relative).is_file():
            raise ValueError(f'内置规则覆盖文件无效：{value}')
    if args.web_base_version or args.web_overlay:
        if not args.web_base_version or not args.web_overlay:
            raise ValueError('--web-base-version 和 --web-overlay 必须同时提供')
        if not re.fullmatch(r'\d{14}', args.web_base_version):
            raise ValueError('前端底包版本需14位时间戳')
        base_web=ROOT/'dist/hot-update'/args.web_base_version/'files/app/web'
        if not base_web.is_dir(): raise FileNotFoundError(f'前端底包不存在：{base_web}')
        for value in args.web_overlay:
            relative=Path(value)
            if relative.is_absolute() or '..' in relative.parts or not (ROOT/'static'/relative).is_file():
                raise ValueError(f'前端覆盖文件无效：{value}')
    cache=ROOT/'.build/hot-build.json'
    state=json.loads(cache.read_text('utf-8')) if cache.exists() else {}
    desktop_files=list((ROOT/'src-tauri/src').rglob('*.rs'))+list((ROOT/'src-tauri').glob('*.toml'))+list((ROOT/'src-tauri').glob('*.json'))+list((ROOT/'desktop-placeholder').rglob('*'))+[ROOT/'src-tauri/distribution-public-key.hex',ROOT/'src-tauri/build.rs']
    backend_files=list((ROOT/'canvas_core').rglob('*.py'))+list((ROOT/'canvas_core').glob('*.json'))+[ROOT/'main.py',ROOT/'backend_entry.py',ROOT/'installer/pyinstaller/lw-canvas-backend.spec',ROOT/'canvas_core/distribution-public-key.hex',ROOT/'tools/prepare-person-depth-worker.py']
    desktop_files.append(ROOT/'src-tauri/distribution-baseline.txt')
    backend_files += list((ROOT/'tools/video-depth-lab/worker').glob('*.py')) + [ROOT/'tools/video-depth-lab/scripts/build-worker-overlays.py']
    desktop_hash=fingerprint(desktop_files); backend_hash=fingerprint(backend_files)
    desktop=args.desktop_exe.resolve() if args.desktop_exe else ROOT/'src-tauri/target/release/LW-Infinite-Canvas.exe'
    backend=args.backend_dir.resolve() if args.backend_dir else ROOT/'dist/hot-backend/lw-canvas-backend'
    if args.desktop_exe and not desktop.is_file(): raise FileNotFoundError(desktop)
    if args.web_dir and not args.web_dir.is_dir(): raise FileNotFoundError(args.web_dir)
    if args.backend_dir:
        # 显式候选由调用方验证；不强迫专项修复同时升级无关的 Topaz 模块。
        from PyInstaller.archive.readers import CArchiveReader
        try:
            prepared = CArchiveReader(str(backend/'lw-canvas-backend.exe')).open_embedded_archive('PYZ.pyz')
            prepared.extract('main')
        except (OSError, ValueError, KeyError) as error:
            raise ValueError('指定后端缺失或冻结归档损坏') from error
        if not backend_supports_atlas_routes(backend/'lw-canvas-backend.exe'):
            raise ValueError('指定后端缺少重构视界图层或生成结果展示接口')
        if not backend_supports_try_on_depth(backend/'lw-canvas-backend.exe'):
            raise ValueError('指定后端缺少自由换衣深度生成辅助函数')
        if 'canvas_core.ai_set_service' not in prepared.toc:
            raise ValueError('指定后端缺少 AI 片场服务，不能发布覆盖已有客户端')
    if sum((args.bootstrap, args.updater_only, args.web_only)) > 1:
        raise ValueError('--bootstrap、--updater-only 与 --web-only 不能同时使用')
    if not args.web_only:
        if not args.desktop_exe and (state.get('desktop')!=desktop_hash or not desktop.exists()):
            run(['cargo','build','--release','--manifest-path','src-tauri/Cargo.toml']);state['desktop']=desktop_hash
        if not args.backend_dir and not args.bootstrap and not args.updater_only and (
            state.get('backend')!=backend_hash or not backend_supports_current_topaz_models(backend/'lw-canvas-backend.exe')
            or not backend_supports_atlas_routes(backend/'lw-canvas-backend.exe')
            or not backend_supports_try_on_depth(backend/'lw-canvas-backend.exe')
        ):
            # PyInstaller可能把语法错误的main当成不可导入模块而继续产出EXE。
            run([sys.executable,'-m','compileall','-q','main.py','backend_entry.py','canvas_core'])
            run([sys.executable,'-m','PyInstaller','--noconfirm','--distpath','dist/hot-backend','--workpath','.build/hot-backend','installer/pyinstaller/lw-canvas-backend.spec']);state['backend']=backend_hash
            if not backend_supports_current_topaz_models(backend/'lw-canvas-backend.exe'):
                raise RuntimeError('热更新后端仍缺少 Topaz Video 新版模型目录检测，请清理 PyInstaller 缓存后重建')
            if not backend_supports_atlas_routes(backend/'lw-canvas-backend.exe'):
                raise RuntimeError('热更新后端仍缺少重构视界图层或生成结果展示接口，请检查 PyInstaller 构建输入')
            if not backend_supports_try_on_depth(backend/'lw-canvas-backend.exe'):
                raise RuntimeError('热更新后端缺少自由换衣深度生成辅助函数，请检查 PyInstaller 构建输入')
    snapshot=ROOT/'dist/hot-update'/args.version
    snapshot.mkdir(parents=True,exist_ok=False)
    files=snapshot/'files'
    roots=[]
    if args.bootstrap:
        files.mkdir()
        shutil.copy2(desktop,files/'LW无限画布.exe')
    elif args.updater_only:
        files.mkdir()
        shutil.copy2(desktop,files/'LW无限画布.exe')
        target=files/'app/web/js/desktop-updater.js'
        target.parent.mkdir(parents=True)
        shutil.copy2(ROOT/'static/js/desktop-updater.js',target)
        for path in (ROOT/'static').rglob('*.html'):
            target=files/'app/web'/path.relative_to(ROOT/'static')
            target.parent.mkdir(parents=True,exist_ok=True)
            html=path.read_text('utf-8')
            html=re.sub(r'([?&]v=)[^\s\"\'&<>]+',lambda m:m[1]+args.version,html)
            target.write_text(html,encoding='utf-8')
    else:
        if args.web_dir:
            run([sys.executable, 'tools/stage-optional-assets.py', '--web-source', str(args.web_dir.resolve()), '--web-target', str(files/'app/web')])
        elif args.web_base_version:
            run([sys.executable, 'tools/stage-optional-assets.py', '--web-source', str(base_web), '--web-target', str(files/'app/web')])
            for value in args.web_overlay:
                relative=Path(value)
                target=files/'app/web'/relative
                target.parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(ROOT/'static'/relative,target)
        else:
            run([sys.executable, 'tools/stage-optional-assets.py', '--web-source', str(ROOT/'static'), '--web-target', str(files/'app/web')])
        # 用发布序号统一静态资源缓存参数，避免重启后 WebView 仍读取旧脚本。
        for path in (files/'app/web').rglob('*.html'):
            html=path.read_text('utf-8')
            html=re.sub(r'([?&]v=)[^\s\"\'&<>]+',lambda m:m[1]+args.version,html)
            path.write_text(html,encoding='utf-8')
        roots=['app/web']
        if not args.web_only:
            shutil.copytree(backend,files/'app/backend/lw-canvas-backend')
            # 缓存及显式后端也须补齐；仅修改候选，保护已发布底包。
            run([sys.executable, 'tools/stage-optional-assets.py', '--backend',
                 str(files/'app/backend/lw-canvas-backend'), '--require-published'])
            shutil.copy2(desktop,files/'LW无限画布.exe')
            roots.append('app/backend/lw-canvas-backend')
    if not args.bootstrap and not args.updater_only:
        web = files/'app/web'
        page = web/'canvas.html'
        canvas = page.read_text('utf-8') if page.is_file() else ''
        ai_set = web/'ai-set/workbench.js'
        bundle = ai_set.read_text('utf-8') if ai_set.is_file() else ''
        if ("menuAdd('aiSet')" not in canvas or '/static/js/ai-set-node.js' not in canvas
                or not (web/'js/ai-set-node.js').is_file()
                or not all(marker in bundle for marker in ('append-action', 'replace-action-range'))):
            raise ValueError('热更新缺少 AI 片场入口或续写工具，不能使用旧版前端底包')
        audit = audit_web_source(ROOT/'static', files/'app/web')
        audit['allowed_reason'] = (args.allow_web_source_drift or '').strip()
        atomic_json(snapshot/'web-source-audit.json', audit)
        if not audit['matches_source'] and not audit['allowed_reason']:
            raise ValueError('打包前端与当前源码不一致，可能漏发已完成修改；详见 '
                             + str(snapshot/'web-source-audit.json')
                             + '。定向发布须用 --allow-web-source-drift 说明保留差异的原因。')
    history_kind = 'hot-bootstrap' if args.bootstrap else 'hot-updater' if args.updater_only else 'web' if args.web_only else 'hot'
    if args.skills_dir:
        shutil.copytree(args.skills_dir, files/'app/skills')
    for value in args.skill_overlay:
        relative = Path(value)
        target = files/'app/skills'/relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT/'skills'/relative, target)
    if args.preserve_existing_files:
        roots = []
    history_record = make_record(history_kind, args.version, args.notes, min_version=args.min_desktop_version)
    stage_record(ROOT, files/'app/web/update-history.json', history_record)
    manifest={'protocol_version':2 if args.bootstrap else 3,'version':args.version,'min_desktop_version':args.min_desktop_version,'notes':args.notes,'prune_roots':roots,'files':[]}
    for path in sorted(files.rglob('*')):
        if path.is_file():manifest['files'].append({'path':path.relative_to(files).as_posix(),'size':path.stat().st_size,'sha256':digest(path)})
    if args.legacy_bridge:
        assert_legacy_bridge(manifest)
    if not args.bootstrap:
        package_name=f'LW-Infinite-Canvas-Hot-Update-{args.version}.lwcanvas-update'
        package=snapshot/package_name
        with zipfile.ZipFile(package,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6,allowZip64=True) as archive:
            for item in manifest['files']:
                info=zipfile.ZipInfo(item['path'],date_time=(1980,1,1,0,0,0))
                info.compress_type=zipfile.ZIP_DEFLATED
                info.create_system=3
                info.external_attr=0o100644 << 16
                with (files/Path(item['path'])).open('rb') as source, archive.open(info,'w',force_zip64=True) as target:
                    shutil.copyfileobj(source,target,1024*1024)
        manifest['package']={'name':package_name,'size':package.stat().st_size,'sha256':digest(package)}
    atomic_json(snapshot/'manifest.json',manifest)
    atomic_json(cache,state)
    commit_record(ROOT, history_record)
    if args.publish:
        token=(DEFAULT_DATA/'admin-token').read_text('ascii')
        if not args.allow_incompatible_clients:
            assert_active_client_compatibility(distribution_status(args.admin_port, token), args.min_desktop_version)
        kind='hot-bootstrap' if args.bootstrap else 'hot-updater' if args.updater_only else 'hot'
        body=json.dumps({'source':str(snapshot),'kind':kind,'notes':args.notes}).encode()
        request=urllib.request.Request(f'http://127.0.0.1:{args.admin_port}/api/import',data=body,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=15) as response: response.read()
    cleanup = ['powershell','-NoProfile','-ExecutionPolicy','Bypass','-File','tools/clean-development-cache.ps1']
    if args.legacy_bridge and args.web_dir and args.web_dir.resolve() == ROOT/'dist/installer-stage/app/web':
        cleanup.append('-KeepInstallerStage')
    run(cleanup)
    print(json.dumps({'snapshot':str(snapshot),'files':len(manifest['files']),'version':args.version,'publish_requested':args.publish},ensure_ascii=False))


if __name__=='__main__': main()
