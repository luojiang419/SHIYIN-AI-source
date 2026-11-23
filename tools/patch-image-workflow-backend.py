"""验证基线后定向替换图片工作流符号和路由，保留冻结后端其他模块。"""
from __future__ import annotations

import argparse
import ast
import hashlib
import importlib.util
import io
import json
import marshal
from pathlib import Path
import struct
import types
import zlib

from PyInstaller.archive.readers import CArchiveReader
from PyInstaller.archive.writers import CArchiveWriter

ROOT = Path(__file__).resolve().parents[1]
MODULE = 'canvas_core.image_workflow_provider'
TARGETS = {'resolve_image_generation_selection', 'runtime_api_provider', 'get_api_provider',
           'OnlineImageRequest', 'generate_ai_image', 'runtime_providers', 'execute_ai_image_batch',
           'build_online_image_result', 'online_image_request_snapshot', 'create_online_image_task', 'online_image'}
ADDED = {'runtime_image_models', 'prepare_online_image_workflow'}


def signature(code):
    return (code.co_code, code.co_names, code.co_varnames,
            tuple(signature(value) if isinstance(value, types.CodeType) else value for value in code.co_consts))


def functions(code):
    result = {}
    def visit(value):
        if isinstance(value, types.CodeType):
            if value.co_name in TARGETS:
                result[value.co_name] = value
            for child in value.co_consts:
                visit(child)
        elif isinstance(value, bytes) and value[:1] == b'x':
            try:
                decoded = marshal.loads(zlib.decompress(value))
            except Exception:
                return
            if isinstance(decoded, types.CodeType):
                visit(decoded)
    visit(code)
    return result


def update_main(old, baseline):
    installed = functions(old)
    candidates = [functions(compile(baseline, old.co_filename, 'exec', optimize=level, dont_inherit=True)) for level in (0, 1, 2)]
    mismatched = [name for name in TARGETS if name not in installed or not any(
        name in candidate and signature(installed[name]) == signature(candidate[name]) for candidate in candidates)]
    if mismatched:
        raise ValueError('安装版符号与基线不同，拒绝覆盖：' + ', '.join(mismatched))
    current = (ROOT/'main.py').read_text(encoding='utf-8-sig')
    nodes = ast.parse(current).body
    snippets = []
    for node in nodes:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name in TARGETS | ADDED:
            start = min([node.lineno] + [d.lineno for d in node.decorator_list]) - 1
            snippets.append('\n'.join(current.splitlines()[start:node.end_lineno]))
    routes = {('/api/runtime/providers', 'GET'), ('/api/online-image-tasks', 'POST'), ('/api/online-image', 'POST')}
    wrapper = ('import marshal as _workflow_m, zlib as _workflow_z\n'
               f'exec(_workflow_m.loads(_workflow_z.decompress({zlib.compress(marshal.dumps(old), 9)!r})))\n'
               f'_workflow_routes = {routes!r}\n'
               'app.router.routes[:] = [r for r in app.router.routes if not any((getattr(r,"path",None),m) in _workflow_routes for m in getattr(r,"methods",set()))]\n'
               f'exec({chr(10).join(snippets)!r})\n')
    return compile(wrapper, old.co_filename, 'exec', optimize=1, dont_inherit=True)


def patch_pyz(data, baseline):
    if data[:4] != b'PYZ\0' or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError('Python字节码版本不兼容')
    entries = dict(marshal.loads(data[struct.unpack('!i', data[8:12])[0]:]))
    if MODULE in entries:
        raise ValueError('模块已存在，不重复安装增量')
    out = io.BytesIO(data[:16]); out.seek(16); toc = []
    for name, (kind, offset, size) in entries.items():
        chunk = data[offset:offset+size]
        if name == 'main':
            chunk = zlib.compress(marshal.dumps(update_main(marshal.loads(zlib.decompress(chunk)), baseline)), 6)
        toc.append((name, (kind, out.tell(), len(chunk)))); out.write(chunk)
    code = compile((ROOT/'canvas_core/image_workflow_provider.py').read_text(encoding='utf-8-sig'), 'canvas_core/image_workflow_provider.py', 'exec', optimize=1)
    chunk = zlib.compress(marshal.dumps(code), 6)
    toc.append((MODULE, (0, out.tell(), len(chunk)))); out.write(chunk)
    offset = out.tell(); out.write(marshal.dumps(toc)); out.seek(8); out.write(struct.pack('!i', offset))
    return out.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--baseline-main', type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    before = args.original.read_bytes(); archive = CArchiveReader(str(args.original)); out = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        data = archive.extract(name)
        if name == 'PYZ.pyz':
            data = patch_pyz(data, args.baseline_main.read_text(encoding='utf-8-sig'))
        size = len(data)
        if compressed:
            data = zlib.compress(data, 9)
        toc.append((out.tell(), len(data), size, compressed, kind, name)); out.write(data)
    for option in archive.options:
        toc.append((out.tell(), 0, 0, 0, 'o', option))
    offset = out.tell(); serialized = CArchiveWriter._serialize_toc(toc); out.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, before[-CArchiveWriter._COOKIE_LENGTH:])
    out.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, out.tell()+CArchiveWriter._COOKIE_LENGTH, offset, len(serialized), version, library))
    args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_bytes(before+out.getvalue())
    after = CArchiveReader(str(args.output)); a = archive.open_embedded_archive('PYZ.pyz'); b = after.open_embedded_archive('PYZ.pyz')
    changed = {name for name in a.toc if a.extract(name, raw=True) != b.extract(name, raw=True)}
    assert changed == {'main'} and set(b.toc)-set(a.toc) == {MODULE}
    assert all(archive.extract(n) == after.extract(n) for n in archive.toc if n != 'PYZ.pyz')
    assert args.output.read_bytes().startswith(before)
    print(json.dumps({'changed': sorted(changed), 'added': [MODULE], 'prefix_preserved': True,
                      'sha256': hashlib.sha256(args.output.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
