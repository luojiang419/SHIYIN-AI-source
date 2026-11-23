"""生成可校验的魔搭按需图库和自有worker；不改变已发布固定模型。"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import sys
from urllib.parse import urlencode
import zipfile

ROOT = Path(__file__).resolve().parents[1]
REPO = 'jiangjiang419/shiyingai-updates'
RELEASE = '20261103-v1'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def remote_url(relative):
    return f'https://modelscope.cn/api/v1/models/{REPO}/repo?' + urlencode({'Revision': 'master', 'FilePath': relative})


def descriptor(path, relative):
    return {'size': path.stat().st_size, 'sha256': digest(path), 'url': remote_url(relative), 'path': relative}


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def build(output):
    library = ROOT / 'static/assets/pose-gallery/library'
    baseline = json.loads((library / 'manifest.json').read_text(encoding='utf-8'))
    verified = {row['path']: row for row in baseline['files']}
    gallery = {'version': RELEASE, 'source': baseline['source'], 'commit': baseline['commit'],
               'usage': baseline['usage'], 'packages': {}}
    uploads = []
    for kind in ('portrait', 'costume', 'pose'):
        rows = json.loads((library / f'data/{kind}-zh.json').read_text(encoding='utf-8'))
        paths = {'LICENSE', f'data/{kind}-zh.json'}
        for row in rows:
            for value in row.values():
                if isinstance(value, str) and value.startswith(('img/', 'thumbs/')):
                    paths.add(value)
                    if kind == 'pose':
                        p = Path(value)
                        depth = p.parts[0] + '/depth/' + str(Path(*p.parts[1:]).with_suffix('.webp')).replace('\\', '/')
                        if depth in verified:
                            paths.add(depth)
        archive = output / f'gallery-{kind}-{RELEASE}.zip'
        with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_STORED) as bundle:
            for relative in sorted(paths):
                source = library / relative
                if relative not in verified or digest(source) != verified[relative]['sha256']:
                    raise ValueError(f'图库源文件校验失败：{relative}')
                bundle.write(source, relative)
        entry = descriptor(archive, f'optional-assets/{RELEASE}/{archive.name}')
        entry.update(files=len(paths), unpacked_size=sum(verified[p]['size'] for p in paths), entries=len(rows))
        gallery['packages'][kind] = entry
        uploads.append({'local': str(archive), **entry})
        print(kind, entry['size'], entry['entries'], flush=True)
    write(ROOT / 'canvas_core/pose_gallery_manifest.json', gallery)
    worker_sources = json.loads((ROOT / 'tools/video-depth-lab/worker-overlays/manifest.json').read_text())
    workers = {'version': RELEASE, 'workers': {}}
    for flavor, entry in worker_sources.items():
        source = ROOT / 'tools/video-depth-lab/worker-overlays' / entry['file']
        target = output / ('video-depth-' + entry['file'])
        assert digest(source) == entry['sha256']
        shutil.copy2(source, target)
        record = descriptor(target, f'optional-assets/{RELEASE}/{target.name}')
        record['source_sha256'] = entry['source_sha256']
        workers['workers']['video-' + flavor] = record
        uploads.append({'local': str(target), **record})
    sys.path.insert(0, str(ROOT))
    from canvas_core.person_depth_client import PERSON_DEPTH_WORKER_512_SHA256
    person = ROOT / 'dist/person-depth-worker-overlay/person-depth-worker-512.exe'
    assert digest(person) == PERSON_DEPTH_WORKER_512_SHA256
    target = output / person.name
    shutil.copy2(person, target)
    record = descriptor(target, f'optional-assets/{RELEASE}/{target.name}')
    workers['workers']['person-depth'] = record
    uploads.append({'local': str(target), **record})
    write(ROOT / 'canvas_core/optional_workers_manifest.json', workers)
    for name in ('pose_gallery_manifest.json', 'optional_workers_manifest.json'):
        source = ROOT / 'canvas_core' / name
        uploads.append({'local': str(source), **descriptor(source, f'optional-assets/{RELEASE}/{name}')})
    # 公开说明单独保留，图片权利不与应用代码许可混淆。
    notice = output / 'README.md'
    notice.write_text('# 拾影按需组件\n\n图库来源：https://github.com/anhao/ai-pose-gallery-zh 。'
                      '图库图片和原始数据著作权归原作者所有，仅供个人非商业使用，完整许可保留在各图库包LICENSE。'
                      '这些图片不适用MIT许可。自有worker用于现有固定运行时的程序更新，不包含用户数据。\n', encoding='utf-8')
    uploads.append({'local': str(notice), **descriptor(notice, f'optional-assets/{RELEASE}/README.md')})
    write(output / 'upload-plan.json', {'version': RELEASE, 'repo': REPO, 'files': uploads})


def publish(output):
    from modelscope.hub.api import HubApi
    import requests
    plan = json.loads((output / 'upload-plan.json').read_text(encoding='utf-8'))
    api = HubApi()
    reports = []
    for entry in plan['files']:
        source = Path(entry['local'])
        assert source.stat().st_size == entry['size'] and digest(source) == entry['sha256']
        receipt = output / (source.name + '.public-verified.json')
        if receipt.is_file():
            previous = json.loads(receipt.read_text())
            if previous.get('sha256') == entry['sha256'] and previous.get('url') == entry['url']:
                reports.append(previous)
                continue
        print('upload', source.name, entry['size'], flush=True)
        api.upload_file(path_or_fileobj=str(source), path_in_repo=entry['path'], repo_id=plan['repo'],
                        commit_message='publish optional assets ' + plan['version'], disable_tqdm=True)
        print('anonymous verify', source.name, flush=True)
        with requests.Session() as session:
            session.trust_env = False
            with session.get(entry['url'], stream=True, timeout=(20, 120)) as response:
                response.raise_for_status()
                actual, size = hashlib.sha256(), 0
                for chunk in response.iter_content(4 * 1024 * 1024):
                    actual.update(chunk)
                    size += len(chunk)
            normalized = source.suffix in {'.json', '.md'}
            expected_raw = source.read_bytes().replace(b'\r\n', b'\n') if normalized else None
            expected_size = len(expected_raw) if normalized else entry['size']
            expected_sha = hashlib.sha256(expected_raw).hexdigest() if normalized else entry['sha256']
            if size != expected_size or actual.hexdigest() != expected_sha:
                raise ValueError('魔搭匿名完整回读校验失败：' + source.name)
            with session.get(entry['url'], headers={'Range': 'bytes=0-31'}, timeout=(20, 60)) as partial:
                partial.raise_for_status()
                if not (partial.status_code == 206 and len(partial.content) == min(32, entry['size'])
                        or normalized and partial.status_code == 200
                        and (partial.content == expected_raw[:32] and partial.headers.get('Content-Range', '').startswith('bytes 0-31/')
                             or hashlib.sha256(partial.content).hexdigest() == expected_sha)):
                    raise ValueError('魔搭断点下载检查失败：' + source.name)
        report = {**entry, 'anonymous_verified': True, 'range_status': partial.status_code,
                  'remote_sha256': actual.hexdigest(), 'remote_size': size, 'text_newlines_normalized': normalized}
        write(receipt, report)
        reports.append(report)
    write(output / 'publication.json', {'version': plan['version'], 'verified': True, 'files': reports})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'dist/optional-assets' / RELEASE)
    parser.add_argument('--publish', action='store_true')
    parser.add_argument('--publish-only', action='store_true')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    if not args.publish_only:
        build(args.output)
    if args.publish or args.publish_only:
        publish(args.output)
