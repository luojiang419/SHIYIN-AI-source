"""旧版升级检查点必须替换完整应用，用户数据始终不在包内。"""
LEGACY_HOT_UPDATE_MIN_DESKTOP_VERSION = '1.0.0'


def assert_legacy_bridge(manifest):
    paths = {item['path'] for item in manifest.get('files', [])}
    if (manifest.get('protocol_version') != 3
            or manifest.get('min_desktop_version') != LEGACY_HOT_UPDATE_MIN_DESKTOP_VERSION
            or 'LW无限画布.exe' not in paths
            or 'app/backend/lw-canvas-backend/lw-canvas-backend.exe' not in paths
            or 'app/web/index.html' not in paths
            or not {'app/web', 'app/backend/lw-canvas-backend'} <= set(manifest.get('prune_roots', []))
            or any(path != 'LW无限画布.exe' and not path.startswith(
                ('app/web/', 'app/backend/lw-canvas-backend/', 'app/skills/')) for path in paths)):
        raise ValueError('兼容检查点必须包含完整桌面宿主、后端和前端，最低桌面版本为1.0.0，不能包含用户数据')
