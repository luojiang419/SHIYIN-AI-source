"""将导演台增量合并到安装版，保留其他修改并记录回退原件；不重启应用。"""
from __future__ import annotations

import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
FILES = ['canvas.html', 'smart-canvas.html', 'js/director-3d.js', 'js/canvas.js', 'js/smart-canvas.js',
         'css/director-3d.css', 'director/index.html']


def digest(value):
    return hashlib.sha256(value).hexdigest()


def text(value):
    return value.decode('utf-8-sig').replace('\r\n', '\n')


def merge(current, base, changed, stage):
    if current == base or text(current) == text(base):
        return changed
    if text(current) == text(changed):
        return current
    paths = [stage / name for name in ['installed.txt', 'base.txt', 'changed.txt']]
    for path, value in zip(paths, [current, base, changed]):
        path.write_text(text(value), encoding='utf-8', newline='\n')
    result = subprocess.run(['git', 'merge-file', '-p', *map(str, paths)], capture_output=True)
    if result.returncode:
        conflict = stage.parent / 'merge-conflict.txt'
        conflict.write_bytes(result.stdout)
        raise RuntimeError(f'安装版合并存在冲突；已停止，尚未替换文件。冲突保存在 {conflict}')
    return result.stdout


def merge_html(relative, current, changed):
    content, desired = text(current), text(changed)
    if relative == 'director/index.html':
        patterns = [r'(<script type="module" crossorigin src=")[^"]+("[^>]*></script>)',
                    r'(<link rel="stylesheet" crossorigin href=")[^"]+("[^>]*>)']
        for pattern in patterns:
            source = re.search(pattern, desired)
            if not source or len(re.findall(pattern, content)) != 1:
                raise RuntimeError('导演台入口结构不匹配，停止同步')
            content = re.sub(pattern, lambda _: source.group(0), content, count=1)
    else:
        assets = ['js/director-3d.js', 'css/director-3d.css', 'js/canvas.js', 'js/smart-canvas.js']
        for asset in assets:
            pattern = r'/static/' + re.escape(asset) + r'(?:\?[^"\s]+)?'
            desired_url = re.search(pattern, desired)
            if not desired_url:
                continue
            version = re.search(r'[?&]v=([^&"]+)', desired_url.group(0))
            if not version:
                raise RuntimeError('源码缺少缓存版本标识')

            def replace(match):
                old = match.group(0)
                if re.search(r'[?&]v=', old):
                    return re.sub(r'([?&]v=)[^&"]+', lambda value: value[1] + version[1], old)
                return old + ('&' if '?' in old else '?') + 'v=' + version[1]

            content, count = re.subn(pattern, replace, content)
            if not count:
                raise RuntimeError(f'安装版缺少资源入口：{asset}')
    return content.encode('utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--install-root', type=Path, default=Path('D:/Program Files/SHIYIN AI'))
    parser.add_argument('--base-ref', default='2c727417')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    installed = args.install_root.resolve()
    web = installed / 'app/web'
    if not (installed / 'SHIYIN AI.exe').is_file() or not (web / 'director/index.html').is_file():
        raise SystemExit('安装目录无效，停止同步')
    for name in ['index-oQuo7db8.js', 'index-BaMsYsAL.css']:
        local = ROOT / 'static/director/assets' / name
        target = web / 'director/assets' / name
        if target.exists() and digest(target.read_bytes().replace(b'\r\n', b'\n')) != digest(local.read_bytes().replace(b'\r\n', b'\n')):
            raise SystemExit(f'安装版原导演台基座含额外修改：{name}；需先适配，未写入')
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:6]
    stage = ROOT / '.codex-tmp' / ('director-sync-' + stamp)
    stage.mkdir(parents=True)
    generated = re.findall(r'/static/(director/assets/workbench-[\w-]+\.(?:js|css))',
                           (ROOT / 'static/director/index.html').read_text(encoding='utf-8'))
    if len(generated) != 2:
        raise SystemExit('请先执行 npm run director:build')
    results = {}
    with tempfile.TemporaryDirectory(prefix='merge-', dir=stage) as merge_dir:
        for relative in FILES:
            target = web / relative
            if not target.is_file():
                raise RuntimeError(f'安装版缺少待合并文件：{relative}')
            current = target.read_bytes()
            base = subprocess.check_output(['git', 'show', f'{args.base_ref}:static/{relative}'], cwd=ROOT)
            changed = (ROOT / 'static' / relative).read_bytes()
            value = merge_html(relative, current, changed) if relative.endswith('.html') else merge(current, base, changed, Path(merge_dir))
            results[relative] = value
    models = json.loads((ROOT / 'static/director/models/storyboarder/manifest.json').read_text(encoding='utf-8'))
    model_files = ['director/models/storyboarder/manifest.json']
    for model in [*models['models'], *models.get('resources', [])]:
        relative = 'director/models/storyboarder/' + model['file']
        value = (ROOT / 'static' / relative).read_bytes()
        if len(value) != model['size'] or digest(value) != model['sha256']:
            raise RuntimeError(f'Storyboarder 模型校验失败：{model["file"]}')
        model_files.append(relative)
    for relative in [*generated, 'director/NOTICE', *model_files]:
        results[relative] = (ROOT / 'static' / relative).read_bytes()
    # 模型和既有脚本已校验但未变化时，不重写时间戳或重复保存相同的回退副本。
    results = {relative:value for relative,value in results.items()
               if not (web / relative).is_file() or digest((web / relative).read_bytes()) != digest(value)}
    manifest = {'installRoot':str(installed), 'stage':str(stage), 'baseRef':args.base_ref, 'files':[]}
    for relative, value in results.items():
        destination = stage / 'files' / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(value)
        target = web / relative
        manifest['files'].append({'path':relative, 'before':digest(target.read_bytes()) if target.exists() else None, 'after':digest(value)})
    if args.apply:
        backup = installed / 'backup' / ('director-ai-' + stamp)
        backup.mkdir(parents=True)
        manifest['backup'] = str(backup)
        # 所有内容已合并完成后才开始替换；备份完成前不写应用目录。
        for record in manifest['files']:
            target = web / record['path']
            if target.exists():
                original = backup / record['path']
                original.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(target, original)
        try:
            # 新资源先就位，入口最后切换，避免运行中的软件拿到缺失资源。
            for relative in sorted(results, key=lambda name: (name.endswith('.html'), name)):
                target = web / relative
                if target.is_relative_to(web.resolve()) is False:
                    raise RuntimeError('目标路径越界')
                target.parent.mkdir(parents=True, exist_ok=True)
                temporary = target.with_name(target.name + '.director-new')
                temporary.write_bytes(results[relative])
                temporary.replace(target)
            for record in manifest['files']:
                if digest((web / record['path']).read_bytes()) != record['after']:
                    raise RuntimeError('安装版文件校验失败')
        except Exception:
            for record in manifest['files']:
                target, original = web / record['path'], backup / record['path']
                if original.exists():
                    shutil.copy2(original, target)
                elif record['before'] is None:
                    target.unlink(missing_ok=True)
            raise
        (backup / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    (stage / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'applied':args.apply,'files':len(results),'stage':str(stage),'backup':manifest.get('backup')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
