"""定向更新 Atlas 编辑模块；校验旧源码基线并保留其余冻结模块。"""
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

MODULES = {"canvas_core.atlas." + name for name in (
    "submission", "edit_jobs", "layer_edits", "local_edits", "edit_contracts", "ai_provider", "shiyin_bridge")}


def signature(code):
    return (code.co_code, code.co_names, code.co_varnames,
            tuple(signature(v) if isinstance(v, types.CodeType) else v for v in code.co_consts))


def patch_pyz(data, source_root, baseline):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("当前 Python 与冻结后端字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    if not MODULES <= entries.keys():
        raise ValueError("冻结后端缺少预期 Atlas 模块")
    output = io.BytesIO(data[:16]); output.seek(16)
    toc = []
    for name, (kind, position, length) in entries.items():
        chunk = data[position:position+length]
        if name in MODULES:
            old = marshal.loads(zlib.decompress(chunk))
            relative = Path(*name.split('.')).with_suffix('.py')
            previous = (baseline/relative).read_text(encoding='utf-8-sig')
            if not any(signature(old) == signature(compile(previous, old.co_filename, 'exec', optimize=n)) for n in (0, 1)):
                raise ValueError(f"{name} 与更新前源码不同，拒绝覆盖安装版未知修改")
            source = (source_root/relative).read_text(encoding='utf-8-sig')
            chunk = zlib.compress(marshal.dumps(compile(source, old.co_filename, 'exec', optimize=1)), 6)
        toc.append((name, (kind, output.tell(), len(chunk)))); output.write(chunk)
    position = output.tell(); output.write(marshal.dumps(toc))
    output.seek(8); output.write(struct.pack('!i', position))
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--baseline', type=Path, required=True)
    parser.add_argument('--preserve-running-prefix', action='store_true',
                        help='保留原 EXE 全部字节作为前缀，使旧运行进程的延迟导入偏移保持有效')
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    source_root = Path(__file__).resolve().parents[1]
    archive = CArchiveReader(str(args.original)); original = args.original.read_bytes()
    payload = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        data = archive.extract(name)
        if name == 'PYZ.pyz':
            data = patch_pyz(data, source_root, args.baseline)
        raw_length = len(data)
        if compressed:
            data = zlib.compress(data, 9)
        toc.append((payload.tell(), len(data), raw_length, compressed, kind, name)); payload.write(data)
    for option in archive.options:
        toc.append((payload.tell(), 0, 0, 0, 'o', option))
    position = payload.tell(); serialized = CArchiveWriter._serialize_toc(toc); payload.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, original[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, payload.tell()+CArchiveWriter._COOKIE_LENGTH,
                              position, len(serialized), version, library))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    prefix = original if args.preserve_running_prefix else original[:archive._start_offset]
    args.output.write_bytes(prefix+payload.getvalue())
    updated = CArchiveReader(str(args.output))
    before, after = archive.open_embedded_archive('PYZ.pyz'), updated.open_embedded_archive('PYZ.pyz')
    changed = {name for name in before.toc if before.extract(name, raw=True) != after.extract(name, raw=True)}
    assert changed <= MODULES and before.toc.keys() == after.toc.keys(), changed
    for name in MODULES:
        relative = Path(*name.split('.')).with_suffix('.py')
        current = after.extract(name)
        assert signature(current) == signature(compile((source_root/relative).read_text(encoding='utf-8-sig'), current.co_filename, 'exec', optimize=1)), name
    assert all(archive.extract(n) == updated.extract(n) for n in archive.toc if n != 'PYZ.pyz')
    print(json.dumps({'changed_modules': sorted(changed), 'other_archive_members_unchanged': True,
                      'running_archive_prefix_preserved': args.preserve_running_prefix,
                      'original_sha256': hashlib.sha256(original).hexdigest(),
                      'backend_sha256': hashlib.sha256(args.output.read_bytes()).hexdigest()}, ensure_ascii=False))


if __name__ == '__main__':
    main()
