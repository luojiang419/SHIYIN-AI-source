"""备份并仅同步角色合成工作台相关web文件和用户自用图库。保留安装版其他修改。"""
import datetime
import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INSTALL = Path(r"D:\Program Files\SHIYIN AI")
VERSION = "20261122.1"


def patch_html(text):
    if 'id="poseGalleryHeaderActions"' not in text:
        anchor = '        </header>'
        assert text.count(anchor) == 1
        before = text[:text.index(anchor)]
        closing = before.rfind('            </div>')
        assert closing >= 0
        actions = '                <div id="poseGalleryHeaderActions" class="pg-header-actions" hidden><button class="pg-btn" type="button" data-pg="refresh">刷新素材与 API</button><button class="pg-btn" type="button" data-pg="clear">清空配方</button></div>\n'
        text = text[:closing] + actions + text[closing:]
    if 'id="assetTabRoleStudio"' not in text:
        anchor = '        </div>\n\n        <main id="assetManagerRoot"'
        assert text.count(anchor) == 1, "素材标签锚点不唯一"
        text = text.replace(anchor, '            <button id="assetTabRoleStudio" type="button" data-tab="role-studio"><i data-lucide="scan-face"></i><span>角色合成</span></button>\n' + anchor, 1)
    if 'id="poseGalleryRoot"' not in text:
        anchor = '<main id="assetManagerRoot" class="asset-manager-root"></main>'
        assert text.count(anchor) == 1
        text = text.replace(anchor, anchor + '\n        <main id="poseGalleryRoot" class="pose-gallery-root" hidden aria-label="AI角色参考与合成工作台"></main>', 1)
    if '/static/css/pose-gallery.css' not in text:
        text = text.replace('</head>', f'    <link rel="stylesheet" href="/static/css/pose-gallery.css?v={VERSION}">\n</head>', 1)
    if '/static/vendor/js/pose-gallery-workbench.js' not in text:
        anchor = '    <script src="/static/js/asset-manager.js'
        assert text.count(anchor) == 1
        text = text.replace(anchor, f'    <script src="/static/vendor/js/pose-gallery-workbench.js?v={VERSION}"></script>\n' + anchor, 1)
    text = re.sub(r'(/static/js/asset-manager\.js\?[^"\s]*)', lambda m: m[1] if 'pose-gallery=' in m[1] else m[1] + '&pose-gallery=' + VERSION, text)
    text = re.sub(r'((?:pose-gallery\.css|pose-gallery-workbench\.js)\?v=)[^"&\s]+', lambda m: m[1] + VERSION, text)
    text = re.sub(r'(pose-gallery=)[^"&\s]+', lambda m: m[1] + VERSION, text)
    return text


def patch_js(text):
    if 'window.PoseGalleryWorkbench?.mount' in text:
        if "document.getElementById('poseGalleryHeaderActions').hidden" not in text:
            anchor = "    document.getElementById('poseGalleryRoot').hidden = !roleStudio;\n"
            assert text.count(anchor) == 1
            text = text.replace(anchor, anchor + "    document.getElementById('poseGalleryHeaderActions').hidden = !roleStudio;\n")
        return text
    source = (ROOT / 'static/js/asset-manager.js').read_text(encoding='utf-8')
    start = source.index("    const roleStudio = activeTab === 'role-studio';")
    end = source.index('    const scrollState =', start)
    anchor = "    if(activeTab === 'workflows') activeTab = 'assets';\n"
    assert text.count(anchor) == 1, "素材库render锚点不唯一"
    return text.replace(anchor, anchor + source[start:end], 1)


def main(web_only=False):
    assert (INSTALL / 'SHIYIN AI.exe').is_file(), '安装位置不符'
    web = INSTALL / 'app/web'
    patches = {}
    for relative, patch in [('asset-manager.html', patch_html), ('js/asset-manager.js', patch_js)]:
        original = (web / relative).read_bytes()
        text = original.decode('utf-8').replace('\r\n', '\n')
        updated = patch(text)
        patches[relative] = original if updated == text else updated.replace('\n', '\r\n' if b'\r\n' in original else '\n').encode('utf-8')
    library = ROOT / 'static/assets/pose-gallery/library'
    manifest_path = library / 'manifest.json'
    if web_only and not manifest_path.is_file():
        manifest_path = web / 'assets/pose-gallery/library/manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    files = ['css/pose-gallery.css', 'css/pose-gallery-viewer.css', 'vendor/js/pose-gallery-workbench.js', 'assets/pose-gallery/LICENSE']
    if not web_only:
        files.append('assets/pose-gallery/library/manifest.json')
    for row in ([] if web_only else manifest['files']):
        relative = Path(row['path'])
        assert not relative.is_absolute() and '..' not in relative.parts
        file = library / relative
        assert hashlib.sha256(file.read_bytes()).hexdigest() == row['sha256'], f'源文件校验失败：{relative}'
        files.append('assets/pose-gallery/library/' + relative.as_posix())
    assert all((ROOT / 'static' / rel).is_file() for rel in files)
    backup = INSTALL / 'backup' / ('pose-gallery-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
    backup.mkdir(parents=True, exist_ok=False)
    changed = []

    def write(relative, content):
        destination = web / relative
        if destination.is_file() and destination.read_bytes() == content:
            return
        existed = destination.exists()
        if existed:
            original = backup / relative
            original.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(destination, original)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(content)
        assert destination.read_bytes() == content
        changed.append({'path': relative, 'previously_existed': existed, 'sha256': hashlib.sha256(content).hexdigest()})

    for rel, content in patches.items():
        write(rel, content)
    for rel in files:
        write(rel, (ROOT / 'static' / rel).read_bytes())
    report = {'install': str(INSTALL), 'backup': str(backup), 'files_changed': len(changed), 'files': changed, 'web_only': web_only,
              'library_files': len(manifest['files']), 'scope': '仅角色合成web及用户自用参考图库；保留账号、配置、data、固定模型与其他安装版修改'}
    (backup / 'sync-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    evidence = ROOT / '本地资料/产出/验证输出/角色合成工作台-20261102'
    evidence.mkdir(parents=True, exist_ok=True)
    (evidence / 'deployment.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in report.items() if k != 'files'}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--web-only', action='store_true', help='只同步工作台web文件，保留已经安装的个人图库')
    main(web_only=parser.parse_args().web_only)
