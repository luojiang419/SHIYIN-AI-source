"""核对三个入口符号基线后增补API线路模块，保留其余冻结业务代码。"""
from __future__ import annotations
import argparse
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
MODULE = 'canvas_core.api_network'
BRIDGE = 'canvas_core.atlas.shiyin_bridge'
TARGETS = {'normalize_provider', 'ApiProviderPayload', 'TestConnectionPayload'}


def signature(code):
    return (code.co_code, code.co_names, code.co_varnames,
            tuple(signature(v) if isinstance(v, types.CodeType) else v for v in code.co_consts))


def symbols(source, filename, optimize):
    code = compile(source, filename, 'exec', optimize=optimize, dont_inherit=True)
    return {c.co_name: c for c in code.co_consts if isinstance(c, types.CodeType) and c.co_name in TARGETS}


def update_main(old, baseline):
    if '_api_network_overlay_v1' in old.co_names:
        raise ValueError('后端已包含线路增量，拒绝重复包裹')
    previous = [symbols(baseline, old.co_filename, level) for level in (0, 1, 2)]
    current = symbols((ROOT/'main.py').read_text(encoding='utf-8-sig'), old.co_filename, 1)
    found = set()
    constants = []
    for c in old.co_consts:
        if isinstance(c, types.CodeType) and c.co_name in TARGETS:
            if not any(signature(c) == signature(s[c.co_name]) for s in previous):
                raise ValueError(c.co_name + '与基线不同，拒绝覆盖安装版修改')
            found.add(c.co_name)
            c = current[c.co_name]
        constants.append(c)
    if found != TARGETS:
        raise ValueError('缺少预期平台配置符号')
    updated = old.replace(co_consts=tuple(constants))
    # 除三个明确核对的符号外，原主模块指令及其他常量保持原样。
    wrapper = ("import marshal as _network_m, zlib as _network_z\n"
               "_api_network_overlay_v1 = True\n"
               f"exec(_network_m.loads(_network_z.decompress({zlib.compress(marshal.dumps(updated), 9)!r})))\n"
               "from canvas_core.api_network import register_api_network\n"
               "register_api_network(app, globals())\n")
    return compile(wrapper, old.co_filename, 'exec', optimize=1)


def patch_pyz(data, baseline, baseline_bridge):
    if data[:4] != b'PYZ\0' or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError('Python字节码版本不兼容')
    entries = dict(marshal.loads(data[struct.unpack('!i', data[8:12])[0]:]))
    if MODULE in entries:
        raise ValueError('模块已存在，拒绝重复增量')
    out = io.BytesIO(data[:16]); out.seek(16); toc = []
    for name, (kind, offset, size) in entries.items():
        chunk = data[offset:offset+size]
        if name == 'main':
            chunk = zlib.compress(marshal.dumps(update_main(marshal.loads(zlib.decompress(chunk)), baseline)), 6)
        elif name == BRIDGE:
            previous = marshal.loads(zlib.decompress(chunk))
            if not any(signature(previous) == signature(compile(baseline_bridge, previous.co_filename, 'exec', optimize=level, dont_inherit=True)) for level in (0, 1, 2)):
                raise ValueError('Atlas宿主适配模块与基线不同')
            current = (ROOT/'canvas_core/atlas/shiyin_bridge.py').read_text(encoding='utf-8-sig')
            chunk = zlib.compress(marshal.dumps(compile(current, previous.co_filename, 'exec', optimize=1, dont_inherit=True)), 6)
        toc.append((name, (kind, out.tell(), len(chunk)))); out.write(chunk)
    code = compile((ROOT/'canvas_core/api_network.py').read_text(encoding='utf-8-sig'), 'canvas_core/api_network.py', 'exec', optimize=1)
    chunk = zlib.compress(marshal.dumps(code), 6)
    toc.append((MODULE, (0, out.tell(), len(chunk)))); out.write(chunk)
    offset = out.tell(); out.write(marshal.dumps(toc)); out.seek(8); out.write(struct.pack('!i', offset))
    return out.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--baseline-main', type=Path, required=True)
    parser.add_argument('--baseline-bridge', type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    before = args.original.read_bytes(); archive = CArchiveReader(str(args.original)); out = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        data = archive.extract(name)
        if name == 'PYZ.pyz':
            data = patch_pyz(data, args.baseline_main.read_text(encoding='utf-8-sig'), args.baseline_bridge.read_text(encoding='utf-8-sig'))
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
    assert changed == {'main', BRIDGE} and set(b.toc)-set(a.toc) == {MODULE}
    assert all(archive.extract(n) == after.extract(n) for n in archive.toc if n != 'PYZ.pyz')
    assert args.output.read_bytes().startswith(before)
    print(json.dumps({'changed': sorted(changed), 'added': [MODULE], 'prefix_preserved': True, 'sha256': hashlib.sha256(args.output.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
