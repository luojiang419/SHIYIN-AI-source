"""把本次助手修改叠加到现有冻结后端，保留其他模块与安装版既有改动。"""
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


REPLACEMENTS = {"canvas_llm", "_run_canvas_prompt_task"}
HELPERS = {"assistant_unavailable_error", "assistant_failure_summary", "resolve_chat_transport", "request_llm_json"}


def patch_main(original, source):
    if "_assistant_failover_overlay_v1" in original.co_names:
        raise ValueError("目标已含助手补丁，请使用本次更新前的原件")
    tree = ast.parse(source)
    nodes = {node.name: node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
    replacements = {}
    for name in REPLACEMENTS:
        node = nodes[name]
        node.decorator_list = []
        compiled = compile(ast.Module(body=[node], type_ignores=[]), "main.py", "exec", optimize=1)
        replacements[name] = next(value for value in compiled.co_consts if isinstance(value, types.CodeType))
    replaced = set()
    constants = []
    for value in original.co_consts:
        if isinstance(value, types.CodeType) and value.co_name in replacements:
            replaced.add(value.co_name)
            value = replacements[value.co_name]
        constants.append(value)
    if replaced != REPLACEMENTS:
        raise ValueError(f"冻结模块缺少预期函数：{REPLACEMENTS - replaced}")
    patched = original.replace(co_consts=tuple(constants))
    helper_code = ast.unparse(ast.Module(body=[nodes[name] for name in nodes if name in HELPERS], type_ignores=[]))
    wrapper = (
        "import marshal as _assistant_marshal, zlib as _assistant_zlib\n"
        "_assistant_failover_overlay_v1 = True\n"
        f"exec(_assistant_marshal.loads(_assistant_zlib.decompress({zlib.compress(marshal.dumps(patched), 9)!r})))\n"
        "_resolve_chat_transport_once = resolve_chat_transport\n"
        "_request_llm_json_once = request_llm_json\n"
        + helper_code + "\n"
    )
    return compile(wrapper, "main.py", "exec", optimize=1)


def patch_pyz(data, source):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("当前Python与冻结后端字节码版本不一致")
    toc = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    if "main" not in toc:
        raise ValueError("冻结后端缺少main模块")
    output = io.BytesIO(data[:16]); output.seek(16)
    updated = []
    for name, (kind, position, size) in toc.items():
        chunk = data[position:position + size]
        if name == "main":
            chunk = zlib.compress(marshal.dumps(patch_main(marshal.loads(zlib.decompress(chunk)), source)), 6)
        updated.append((name, (kind, output.tell(), len(chunk))))
        output.write(chunk)
    offset = output.tell(); output.write(marshal.dumps(updated))
    output.seek(8); output.write(struct.pack("!i", offset))
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    source_path = Path(__file__).resolve().parent.parent / "main.py"
    source = source_path.read_text(encoding="utf-8-sig")
    archive = CArchiveReader(str(args.original))
    original = args.original.read_bytes()
    payload = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        data = archive.extract(name)
        if name == "PYZ.pyz":
            data = patch_pyz(data, source)
        raw_size = len(data)
        if compressed:
            data = zlib.compress(data, 9)
        toc.append((payload.tell(), len(data), raw_size, compressed, kind, name)); payload.write(data)
    for option in archive.options:
        toc.append((payload.tell(), 0, 0, 0, "o", option))
    offset = payload.tell(); serialized = CArchiveWriter._serialize_toc(toc); payload.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, original[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, payload.tell() + CArchiveWriter._COOKIE_LENGTH,
                              offset, len(serialized), version, library))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(original[:archive._start_offset] + payload.getvalue())
    after = CArchiveReader(str(args.output))
    before_pyz, after_pyz = archive.open_embedded_archive("PYZ.pyz"), after.open_embedded_archive("PYZ.pyz")
    changed = {name for name in before_pyz.toc if before_pyz.extract(name, raw=True) != after_pyz.extract(name, raw=True)}
    assert changed == {"main"} and before_pyz.toc.keys() == after_pyz.toc.keys(), changed
    assert all(archive.extract(name) == after.extract(name) for name in archive.toc if name != "PYZ.pyz")
    print(json.dumps({"changed_modules": sorted(changed), "replaced_functions": sorted(REPLACEMENTS),
                      "original_sha256": hashlib.sha256(original).hexdigest(),
                      "backend_sha256": hashlib.sha256(args.output.read_bytes()).hexdigest(),
                      "source_sha256": hashlib.sha256(source.encode()).hexdigest(),
                      "other_archive_members_unchanged": True}, ensure_ascii=False))


if __name__ == "__main__":
    main()
