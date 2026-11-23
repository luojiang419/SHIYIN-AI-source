"""发布现有教程媒体到魔搭，并复用按需资源发布器的匿名回读校验。"""
import argparse
import importlib.util
from pathlib import Path
import sys

from tutorial_assets import tutorial_files

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('optional_builder', ROOT / 'tools/build-optional-assets.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--version', default='20261110-v2')
    parser.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    if not args.version.replace('-', '').isalnum():
        parser.error('invalid version')
    source = ROOT / 'static/tutorial'
    files = [name for name in tutorial_files(source) if Path(name).suffix in {'.mp4', '.webm'}]
    files.append('shiyin-tutorial.zip')
    output = ROOT / 'dist/optional-assets' / args.version
    output.mkdir(parents=True, exist_ok=True)
    entries, uploads = {}, []
    for name in files:
        path = source / name
        entry = builder.descriptor(path, f'tutorial-assets/{args.version}/{name}')
        entries[name] = entry
        uploads.append({'local': str(path), **entry})
    manifest = ROOT / 'canvas_core/tutorial_manifest.json'
    if (output / 'publication.json').is_file():
        import json
        previous = json.loads((output / 'upload-plan.json').read_text(encoding='utf-8'))
        old = {entry['path']: entry['sha256'] for entry in previous['files'] if not entry['path'].endswith('tutorial_manifest.json')}
        if old != {entry['path']: entry['sha256'] for entry in uploads}:
            raise ValueError('已发布版本禁止覆盖，请指定新的 --version')
    builder.write(manifest, {'version': args.version, 'files': entries})
    uploads.append({'local': str(manifest), **builder.descriptor(manifest, f'tutorial-assets/{args.version}/tutorial_manifest.json')})
    builder.write(output / 'upload-plan.json', {'version': args.version, 'repo': builder.REPO, 'files': uploads})
    if args.publish:
        builder.publish(output)


if __name__ == '__main__':
    main()
