"""仅同步角色设计器涉及的 Web 文件，三方合并现有脚本并保留安装版 HTML 配置。"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
STAMP = '20261102.5'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--installed', type=Path, default=Path('D:/Program Files/SHIYIN AI'))
parser.add_argument('--report', type=Path, required=True)
parser.add_argument('--base-ref', default='e921f725', help='本功能改造前的源码基线，用于保留安装版其他修改')
parser.add_argument('--apply', action='store_true')
args = parser.parse_args()
WEB = args.installed.resolve() / 'app/web'
assert WEB.is_dir(), '安装版 Web 目录不存在'


def read(path):
    return path.read_text(encoding='utf-8-sig')


def tag(source, name, kind='script'):
    expression = (r'<script\b[^>]*src="/static/js/' + re.escape(name) + r'\?[^\"]*"[^>]*></script>' if kind == 'script'
                  else r'<link\b[^>]*href="/static/css/' + re.escape(name) + r'\?[^\"]*"[^>]*>')
    match = re.search(expression, source)
    assert match, f'源页面缺少资源 {name}'
    return match[0]


def bump(text, filename):
    pattern = r'(/static/js/' + re.escape(filename) + r'\?[^\"]+)'
    def replace(match):
        url = match[0]
        return re.sub(r'character-sheet=[^&"]+', 'character-sheet=' + STAMP, url) if 'character-sheet=' in url else url + '&character-sheet=' + STAMP
    return re.sub(pattern, replace, text)


def html(relative):
    source = read(ROOT / 'static' / relative)
    target = read(WEB / relative)
    if relative == 'canvas.html':
        additions = []
        for name in ['ecommerce-creative.css', 'canvas-character-sheet.css']:
            if f'/static/css/{name}?' not in target:
                additions.append(tag(source, name, 'link'))
            elif name == 'canvas-character-sheet.css':
                target = re.sub(r'<link\b[^>]*href="/static/css/canvas-character-sheet\.css\?[^\"]*"[^>]*>', lambda _: tag(source, name, 'link'), target)
        if additions:
            assert target.count('</head>') == 1
            target = target.replace('</head>', '    ' + '\n    '.join(additions) + '\n</head>')
        for name in ['character-sheet-core.js', 'creative-workspace.js', 'canvas-character-sheet.js']:
            if f'/static/js/{name}?' in target:
                existing = re.compile(r'<script\b[^>]*src="/static/js/' + re.escape(name) + r'\?[^\"]*"[^>]*></script>')
                target = existing.sub(lambda _: tag(source, name), target)
                continue
            anchor = re.search(r'^[ \t]*<script[^\n]*src="/static/js/canvas-film-nodes\.js\?[^\n]*', target, re.M)
            assert anchor, '安装页缺少影视节点脚本入口'
            target = target[:anchor.start()] + '    ' + tag(source, name) + '\n' + target[anchor.start():]
        if "menuAdd('film-character-sheet')" not in target:
            button = re.search(r'<button[^\n]*onclick="menuAdd\(\x27film-character-sheet\x27\)"[^\n]*?</button>', source)
            anchor = re.search(r'^[ \t]*<button[^\n]*onclick="menuAdd\(\x27film-prepare-assets\x27\)"[^\n]*?</button>', target, re.M)
            assert button and anchor, '安装页缺少资产筹备菜单入口'
            target = target[:anchor.end()] + '\n                            ' + button[0] + target[anchor.end():]
        target = bump(bump(bump(target, 'canvas.js'), 'canvas-film-nodes.js'), 'canvas-purpose-menu.js')
    else:
        if '/static/js/creative-workspace.js?' not in target:
            anchor = re.search(r'^[ \t]*<script[^\n]*src="/static/js/ecommerce-creative\.js\?[^\n]*', target, re.M)
            assert anchor, '安装页缺少创意设计脚本入口'
            target = target[:anchor.start()] + '    ' + tag(source, 'creative-workspace.js') + '\n' + target[anchor.start():]
        target = bump(target, 'ecommerce-creative.js')
    return target.encode('utf-8')


def merge_script(relative):
    current = read(WEB / relative)
    modified = read(ROOT / 'static' / relative)
    base = subprocess.check_output(['git', 'show', args.base_ref + ':static/' + relative], cwd=ROOT).decode('utf-8-sig').replace('\r\n', '\n')
    with tempfile.TemporaryDirectory(prefix='character-web-') as folder:
        paths = [Path(folder) / name for name in ['installed', 'base', 'modified']]
        for path, value in zip(paths, [current, base, modified]):
            path.write_text(value, encoding='utf-8', newline='\n')
        result = subprocess.run(['git', 'merge-file', '-p', *map(str, paths)], capture_output=True, cwd=ROOT)
        if result.returncode:
            raise RuntimeError(f'安装版脚本存在需人工解决的冲突：{relative}')
        return result.stdout


new_files = ['js/character-sheet-core.js', 'js/canvas-character-sheet.js', 'js/creative-workspace.js',
             'css/canvas-character-sheet.css', 'vendor/character-sheet/LICENSE.txt', 'vendor/character-sheet/NOTICE.txt']
plan = {name: (ROOT / 'static' / name).read_bytes() for name in new_files}
for name in ['js/canvas.js', 'js/canvas-film-nodes.js', 'js/canvas-purpose-menu.js', 'js/ecommerce-creative.js']:
    plan[name] = merge_script(name)
for name in ['canvas.html', 'ecommerce.html']:
    plan[name] = html(name)

report = {'installed': str(args.installed.resolve()), 'base_ref': args.base_ref, 'applied': False, 'files': [], 'backup': ''}
for name, content in plan.items():
    before = (WEB / name).read_bytes() if (WEB / name).exists() else b''
    report['files'].append({'file': name, 'changed': before != content, 'existed': (WEB / name).exists(),
                            'before_sha256': hashlib.sha256(before).hexdigest(), 'after_sha256': hashlib.sha256(content).hexdigest()})
args.report.parent.mkdir(parents=True, exist_ok=True)


def save_report():
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')


save_report()
if args.apply:
    backup = args.installed.resolve() / 'data/hotfix-backups' / (datetime.now(ZoneInfo('Asia/Shanghai')).strftime('%Y%m%d-%H%M%S') + '-character-sheet')
    backup.mkdir(parents=True)
    report['backup'] = str(backup)
    for entry in report['files']:
        if not entry['changed']:
            continue
        target = WEB / entry['file']
        assert target.resolve().is_relative_to(WEB.resolve())
        if target.exists():
            previous = backup / entry['file']
            previous.parent.mkdir(parents=True, exist_ok=True)
            previous.write_bytes(target.read_bytes())
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name(target.name + '.character-sheet.tmp')
        temporary.write_bytes(plan[entry['file']])
        temporary.replace(target)
        assert hashlib.sha256(target.read_bytes()).hexdigest() == entry['after_sha256']
        entry['written'] = True
        save_report()
    (backup / 'manifest.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    report['applied'] = True
    save_report()
print(json.dumps({'applied': report['applied'], 'changed_files': sum(item['changed'] for item in report['files']), 'backup': report['backup']}, ensure_ascii=False))
