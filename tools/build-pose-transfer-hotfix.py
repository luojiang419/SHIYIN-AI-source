"""从当前已发布 sidecar 定向替换动作迁移模块，保留其余冻结代码。"""
import argparse
import hashlib
import importlib.util
import io
import json
import marshal
from pathlib import Path
import shutil
import struct
import subprocess
import sys
from types import CodeType
import zlib

from PyInstaller.archive.readers import CArchiveReader
from PyInstaller.archive.writers import CArchiveWriter

REPLACED_MODULES = {'main', 'canvas_core.ecommerce', 'canvas_core.fabric_enhancement'}
MAIN_FUNCTIONS = {
    'gemini_reference_part', 'gemini_reference_role_text',
    'ecommerce_fabric_reference_urls', 'apply_fabric_enhancement', 'execute_ecommerce_task',
}
BASE_COMMIT = '44cf50e10114d50bae81450b64ac543407fe3007'


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def signature(value):
    if isinstance(value, CodeType):
        return (value.co_name, value.co_argcount, value.co_posonlyargcount, value.co_kwonlyargcount,
                value.co_flags, value.co_code, value.co_names, tuple(signature(item) for item in value.co_consts))
    return value


def functions(code):
    return {item.co_name: item for item in code.co_consts if isinstance(item, CodeType)}


def compile_source(source, relative, *, extra_view_contracts=False):
    text = (source / relative).read_text(encoding='utf-8')
    if extra_view_contracts:
        needle = '    elif (ref or {}).get("reference_id") == "universal_pose_anchor":'
        assert text.count(needle) == 1
        text = text.replace(needle,
            '    elif role == "source_view_1":\n'
            '        contract = "这是同款服装的第一张补充视角，只提供真实可见的侧面或背面结构；不提供动作、人物或场景。"\n'
            '    elif role == "source_view_2":\n'
            '        contract = "这是同款服装的第二张补充视角，只补足另一视角的真实结构；不可镜像或复制不可见细节。"\n'
            + needle, 1)
    return compile(text, relative, 'exec', optimize=1)


def baseline_code(source, relative):
    text = subprocess.run(['git', 'show', f'{BASE_COMMIT}:{relative}'], cwd=source,
                          capture_output=True, check=True).stdout.decode('utf-8')
    return compile(text, relative, 'exec', optimize=1)


def patch_main(old, source):
    baseline = functions(baseline_code(source, 'main.py'))
    existing = functions(old)
    for name in MAIN_FUNCTIONS:
        if signature(existing[name]) != signature(baseline[name]):
            raise ValueError(f'已发布 main.{name} 与改造前基线不同，不能定向覆盖')
    compiled = functions(compile_source(source, 'main.py', extra_view_contracts=True))
    new_consts = tuple(compiled[item.co_name] if isinstance(item, CodeType) and item.co_name in MAIN_FUNCTIONS else item
                       for item in old.co_consts)
    output = old.replace(co_consts=new_consts)
    before, after = functions(old), functions(output)
    changed = {name for name in before if signature(before[name]) != signature(after[name])}
    if changed != MAIN_FUNCTIONS:
        raise ValueError(f'main 函数范围不符：{changed}')
    return output, sorted(changed)


def patch_pyz(data, source):
    if data[:4] != b'PYZ\0' or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError('构建 Python 与已发布后端字节码版本不一致')
    entries = dict(marshal.loads(data[struct.unpack('!i', data[8:12])[0]:]))
    if not REPLACED_MODULES.issubset(entries):
        raise ValueError('已发布 PYZ 缺少目标模块')
    output = io.BytesIO(data[:16])
    output.seek(16)
    toc = []
    main_changed = []
    for name, (kind, position, size) in entries.items():
        chunk = data[position:position + size]
        if name == 'main':
            old = marshal.loads(zlib.decompress(chunk))
            patched, main_changed = patch_main(old, source)
            chunk = zlib.compress(marshal.dumps(patched), 6)
        elif name in {'canvas_core.ecommerce', 'canvas_core.fabric_enhancement'}:
            relative = name.replace('.', '/') + '.py'
            old = marshal.loads(zlib.decompress(chunk))
            if signature(old) != signature(baseline_code(source, relative)):
                raise ValueError(f'{name} 与改造前基线不同，不能整模块覆盖')
            chunk = zlib.compress(marshal.dumps(compile_source(source, relative)), 6)
        toc.append((name, (kind, output.tell(), len(chunk))))
        output.write(chunk)
    toc_offset = output.tell()
    output.write(marshal.dumps(toc))
    output.seek(8)
    output.write(struct.pack('!i', toc_offset))
    return output.getvalue(), main_changed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base-snapshot', required=True, type=Path)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    if sys.version_info[:2] != (3, 12):
        raise ValueError('需要 Python 3.12')
    args.base_snapshot, args.source, args.output = args.base_snapshot.resolve(), args.source.resolve(), args.output.resolve()
    manifest = json.loads((args.base_snapshot / 'manifest.json').read_text(encoding='utf-8'))
    prefix = 'app/backend/canvas-backend/'
    files = [item for item in manifest['files'] if item['path'].startswith(prefix)]
    if not files:
        raise ValueError('底包不含后端')
    for item in files:
        path = args.base_snapshot / 'files' / item['path']
        if path.stat().st_size != item['size'] or digest(path) != item['sha256']:
            raise ValueError(f'底包校验失败：{item["path"]}')
    shutil.copytree(args.base_snapshot / 'files/app/backend/canvas-backend', args.output)
    target = args.output / 'canvas-backend.exe'
    archive = CArchiveReader(str(target))
    original = target.read_bytes()
    payload = io.BytesIO()
    toc = []
    changed_functions = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        content = archive.extract(name)
        if kind == 'z':
            content, changed_functions = patch_pyz(content, args.source)
        raw_size = len(content)
        if compressed:
            content = zlib.compress(content, 9)
        toc.append((payload.tell(), len(content), raw_size, compressed, kind, name))
        payload.write(content)
    for option in archive.options:
        toc.append((payload.tell(), 0, 0, 0, 'o', option))
    offset = payload.tell()
    serialized = CArchiveWriter._serialize_toc(toc)
    payload.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, original[-CArchiveWriter._COOKIE_LENGTH:])
    if version != 312:
        raise ValueError('底包不是 Python 3.12')
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, payload.tell() + CArchiveWriter._COOKIE_LENGTH,
                              offset, len(serialized), version, library))
    target.write_bytes(original[:archive._start_offset] + payload.getvalue())
    before = CArchiveReader(str(args.base_snapshot / 'files/app/backend/canvas-backend/canvas-backend.exe'))
    after = CArchiveReader(str(target))
    for name in before.toc:
        if before.toc[name][4] != 'z' and before.extract(name) != after.extract(name):
            raise ValueError(f'非 PYZ 项发生变化：{name}')
    before_pyz = before.open_embedded_archive('PYZ.pyz')
    after_pyz = after.open_embedded_archive('PYZ.pyz')
    changed = {name for name in before_pyz.toc if before_pyz.extract(name, raw=True) != after_pyz.extract(name, raw=True)}
    if changed != REPLACED_MODULES:
        raise ValueError(f'意外后端模块差异：{changed}')
    report = {'baseVersion': manifest['version'], 'baseBackendSha256': digest(args.base_snapshot / 'files/app/backend/canvas-backend/canvas-backend.exe'),
              'changedModules': sorted(changed), 'changedMainFunctions': changed_functions,
              'sourceCommit': subprocess.run(['git','rev-parse','HEAD'],cwd=args.source,capture_output=True,text=True,check=True).stdout.strip(),
              'sourceHashes': {name:digest(args.source / (name.replace('.', '/') + '.py')) for name in changed},
              'backendSha256': digest(target), 'otherModulesUnchanged': True, 'otherArchiveEntriesUnchanged': True}
    (args.output.parent / 'backend-provenance.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()
