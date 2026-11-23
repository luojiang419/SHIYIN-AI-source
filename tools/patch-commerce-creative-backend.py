"""仅向现有冻结后端增补/更新创意设计模块，保留安装版其他修改。"""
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

MODULE = "canvas_core.commerce_creative"


def patch_pyz(data, source):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("Python 与冻结后端字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    output = io.BytesIO(data[:16])
    output.seek(16)
    toc = []
    present = MODULE in entries
    for name, (kind, position, size) in entries.items():
        chunk = data[position:position + size]
        if name == MODULE:
            chunk = zlib.compress(marshal.dumps(compile(source, "canvas_core/commerce_creative.py", "exec", optimize=1)), 6)
        elif name == "main" and not present:
            old = marshal.loads(zlib.decompress(chunk))
            wrapper = ("import marshal as _creative_m, zlib as _creative_z\n"
                       "_commerce_creative_overlay_v1 = True\n"
                       f"exec(_creative_m.loads(_creative_z.decompress({zlib.compress(marshal.dumps(old), 9)!r})))\n"
                       "from canvas_core.commerce_creative import register_commerce_creative\n"
                       "register_commerce_creative(app, globals())\n")
            chunk = zlib.compress(marshal.dumps(compile(wrapper, "main.py", "exec", optimize=1)), 6)
        toc.append((name, (kind, output.tell(), len(chunk))))
        output.write(chunk)
    if not present:
        chunk = zlib.compress(marshal.dumps(compile(source, "canvas_core/commerce_creative.py", "exec", optimize=1)), 6)
        toc.append((MODULE, (0, output.tell(), len(chunk))))
        output.write(chunk)
    offset = output.tell()
    output.write(marshal.dumps(toc))
    output.seek(8)
    output.write(struct.pack("!i", offset))
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    source = (Path(__file__).resolve().parents[1] / "canvas_core/commerce_creative.py").read_text(encoding="utf-8")
    archive = CArchiveReader(str(args.original))
    original = args.original.read_bytes()
    payload = io.BytesIO()
    toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        body = archive.extract(name)
        if name == "PYZ.pyz":
            body = patch_pyz(body, source)
        size = len(body)
        if compressed:
            body = zlib.compress(body, 9)
        toc.append((payload.tell(), len(body), size, compressed, kind, name))
        payload.write(body)
    for option in archive.options:
        toc.append((payload.tell(), 0, 0, 0, "o", option))
    offset = payload.tell()
    serialized = CArchiveWriter._serialize_toc(toc)
    payload.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, original[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, payload.tell() + CArchiveWriter._COOKIE_LENGTH,
                              offset, len(serialized), version, library))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(original[:archive._start_offset] + payload.getvalue())
    after = CArchiveReader(str(args.output))
    before_pyz, after_pyz = archive.open_embedded_archive("PYZ.pyz"), after.open_embedded_archive("PYZ.pyz")
    changed = {name for name in before_pyz.toc if before_pyz.extract(name, raw=True) != after_pyz.extract(name, raw=True)}
    added = set(after_pyz.toc) - set(before_pyz.toc)
    assert changed <= {"main", MODULE} and added <= {MODULE}
    assert set(before_pyz.toc) <= set(after_pyz.toc)
    assert all(archive.extract(name) == after.extract(name) for name in archive.toc if name != "PYZ.pyz")
    print(json.dumps({"changed_modules": sorted(changed), "added_modules": sorted(added),
                      "other_archive_members_unchanged": True,
                      "source_sha256": hashlib.sha256(source.encode()).hexdigest(),
                      "backend_sha256": hashlib.sha256(args.output.read_bytes()).hexdigest()}))


if __name__ == "__main__":
    main()
