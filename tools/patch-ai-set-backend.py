"""从当前安装后端增补AI片场服务，只更新对应模块与一次性注册入口。"""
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
import zlib
import types
from PyInstaller.archive.readers import CArchiveReader
from PyInstaller.archive.writers import CArchiveWriter

MODULE = "canvas_core.ai_set_service"


def patch_main_function(code, replacement):
    """保留已部署main及历次包装，仅替换同签名的片场请求传输函数体。"""
    values, count = [], 0
    for value in code.co_consts:
        if isinstance(value, types.CodeType) and value.co_name == replacement.co_name:
            assert (value.co_argcount, value.co_kwonlyargcount, value.co_freevars) == (
                replacement.co_argcount, replacement.co_kwonlyargcount, replacement.co_freevars)
            value, changed = replacement, 1
        elif isinstance(value, types.CodeType):
            value, changed = patch_main_function(value, replacement)
        elif isinstance(value, bytes):
            changed = 0
            try:
                nested = marshal.loads(zlib.decompress(value))
            except (ValueError, TypeError, EOFError, zlib.error):
                nested = None
            if isinstance(nested, types.CodeType):
                nested, changed = patch_main_function(nested, replacement)
                if changed:
                    value = zlib.compress(marshal.dumps(nested), 9)
        else:
            changed = 0
        values.append(value)
        count += changed
    return (code.replace(co_consts=tuple(values)) if count else code), count


def patch_pyz(data, source):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("当前Python与冻结字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    output = io.BytesIO(data[:16]); output.seek(16)
    toc = []
    present = MODULE in entries
    root = Path(__file__).resolve().parents[1]
    functions = [node for node in ast.parse((root / "main.py").read_text(encoding="utf-8")).body
                 if isinstance(node, ast.AsyncFunctionDef) and node.name in {"canvas_llm", "request_llm_json"}]
    if len(functions) != 2:
        raise ValueError("片场助手传输函数缺失")
    module = compile(ast.Module(body=functions, type_ignores=[]), "main.py", "exec", optimize=1)
    replacements = [value for value in module.co_consts if isinstance(value, types.CodeType)]
    for name, (kind, position, size) in entries.items():
        chunk = data[position:position + size]
        if name == MODULE:
            chunk = zlib.compress(marshal.dumps(compile(source, "canvas_core/ai_set_service.py", "exec", optimize=1)), 6)
        elif name == "main":
            old = marshal.loads(zlib.decompress(chunk))
            for replacement in replacements:
                old, count = patch_main_function(old, replacement)
                if count != 1:
                    raise ValueError(f"冻结main中{replacement.co_name}函数数量异常：{count}")
            wrapper = ("import marshal as _ais_m, zlib as _ais_z\n"
                       "_ai_set_overlay_v1=True\n"
                       f"exec(_ais_m.loads(_ais_z.decompress({zlib.compress(marshal.dumps(old), 9)!r})))\n"
                       "from canvas_core.ai_set_service import install_ai_set\n"
                       "install_ai_set(app, globals())\n")
            changed = old if present else compile(wrapper, "main.py", "exec", optimize=1)
            chunk = zlib.compress(marshal.dumps(changed), 6)
        toc.append((name, (kind, output.tell(), len(chunk)))); output.write(chunk)
    if not present:
        chunk = zlib.compress(marshal.dumps(compile(source, "canvas_core/ai_set_service.py", "exec", optimize=1)), 6)
        toc.append((MODULE, (0, output.tell(), len(chunk)))); output.write(chunk)
    offset = output.tell(); output.write(marshal.dumps(toc)); output.seek(8); output.write(struct.pack("!i", offset))
    return output.getvalue()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("original", type=Path); p.add_argument("output", type=Path)
    args = p.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    source = (Path(__file__).resolve().parents[1] / "canvas_core/ai_set_service.py").read_text(encoding="utf-8")
    archive = CArchiveReader(str(args.original)); original = args.original.read_bytes()
    payload = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        body = archive.extract(name)
        if name == "PYZ.pyz":
            body = patch_pyz(body, source)
        size = len(body)
        if compressed:
            body = zlib.compress(body, 9)
        toc.append((payload.tell(), len(body), size, compressed, kind, name)); payload.write(body)
    for option in archive.options:
        toc.append((payload.tell(), 0, 0, 0, "o", option))
    offset = payload.tell(); serialized = CArchiveWriter._serialize_toc(toc); payload.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, original[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, payload.tell() + CArchiveWriter._COOKIE_LENGTH, offset, len(serialized), version, library))
    args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_bytes(original[:archive._start_offset] + payload.getvalue())
    after = CArchiveReader(str(args.output)); before_pyz = archive.open_embedded_archive("PYZ.pyz"); after_pyz = after.open_embedded_archive("PYZ.pyz")
    changed = {name for name in before_pyz.toc if before_pyz.extract(name, raw=True) != after_pyz.extract(name, raw=True)}
    added = set(after_pyz.toc) - set(before_pyz.toc)
    assert changed <= {"main", MODULE} and added <= {MODULE}
    assert set(before_pyz.toc) <= set(after_pyz.toc)
    assert all(archive.extract(name) == after.extract(name) for name in archive.toc if name != "PYZ.pyz")
    print(json.dumps({"changed": sorted(changed), "added": sorted(added), "other_members_unchanged": True, "source_sha256": hashlib.sha256(source.encode()).hexdigest(), "sha256": hashlib.sha256(args.output.read_bytes()).hexdigest()}))


if __name__ == "__main__":
    main()
