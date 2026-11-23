"""定向添加教程下载模块与静态响应，逐字节保留安装版其他冻结模块。"""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import io
import json
import marshal
from pathlib import Path
import struct
import zlib
from PyInstaller.archive.readers import CArchiveReader
from PyInstaller.archive.writers import CArchiveWriter

ROOT = Path(__file__).resolve().parents[1]
MODULE = 'canvas_core.tutorial_assets'


def update_main(old):
    wrapper = ("import marshal as _tutorial_m, zlib as _tutorial_z\n"
               f"exec(_tutorial_m.loads(_tutorial_z.decompress({zlib.compress(marshal.dumps(old), 9)!r})))\n"
               "from canvas_core.tutorial_assets import register_tutorial_overlay\n"
               "register_tutorial_overlay(app, globals())\n")
    return compile(wrapper, old.co_filename, 'exec', optimize=1)


def patch_pyz(data):
    if data[:4] != b'PYZ\0' or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError('Python字节码版本不兼容')
    entries = dict(marshal.loads(data[struct.unpack('!i', data[8:12])[0]:]))
    if MODULE in entries:
        raise ValueError('模块已存在，拒绝重复增量')
    out = io.BytesIO(data[:16]); out.seek(16); toc = []
    for name, (kind, offset, size) in entries.items():
        chunk = data[offset:offset+size]
        if name == 'main':
            chunk = zlib.compress(marshal.dumps(update_main(marshal.loads(zlib.decompress(chunk)))), 6)
        toc.append((name, (kind, out.tell(), len(chunk)))); out.write(chunk)
    code = compile((ROOT/'canvas_core/tutorial_assets.py').read_text(encoding='utf-8-sig'), 'canvas_core/tutorial_assets.py', 'exec', optimize=1)
    chunk = zlib.compress(marshal.dumps(code), 6)
    toc.append((MODULE, (0, out.tell(), len(chunk)))); out.write(chunk)
    offset = out.tell(); out.write(marshal.dumps(toc)); out.seek(8); out.write(struct.pack('!i', offset))
    return out.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    before = args.original.read_bytes(); archive = CArchiveReader(str(args.original)); out = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        data = archive.extract(name)
        if name == 'PYZ.pyz':
            data = patch_pyz(data)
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
    print(json.dumps({'changed': sorted(changed), 'added': [MODULE], 'prefix_preserved': True, 'sha256': hashlib.sha256(args.output.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
