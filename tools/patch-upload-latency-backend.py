"""从当前安装后端生成上传等待修复的补丁候选（任务331第二部分）。

替换内容：
- canvas_core.image_upload：正向图片只读文件头，不再为方向检查完整解码；
- main：上传接口把写盘、方向检查与媒体登记移出事件循环，并在独立线程池预生成 384/512 缩略图；
  JPEG 缩略图按 DCT 缩放解码；电商任务列表首次加载移入线程池。

main 采用覆盖层：先原样执行已部署 main，再定义新增符号；已改动函数通过替换 __code__ 保持原函数对象，
已注册的 FastAPI 路由与其他模块持有的引用因此同时生效。

用法：python tools/patch-upload-latency-backend.py <当前 lw-canvas-backend.exe> <新输出 exe>
"""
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
import subprocess
import types
import zlib
from PyInstaller.archive.readers import CArchiveReader
from PyInstaller.archive.writers import CArchiveWriter

ROOT = Path(__file__).resolve().parents[1]
BASE_REV = "443e6616"
MODULES = {"canvas_core.image_upload": "canvas_core/image_upload.py"}
CHANGED_FUNCTIONS = ("build_media_preview", "get_or_build_media_preview", "upload_ai_reference",
                     "list_ecommerce_tasks", "ecommerce_task_status")
ADDED_SYMBOLS = ("draft_media_preview_source", "save_media_preview_image", "build_media_preview_set",
                 "UPLOAD_PREVIEW_EXECUTOR", "UPLOAD_IMAGE_PREVIEW_WIDTHS", "UPLOAD_VIDEO_PREVIEW_WIDTHS",
                 "write_upload_bytes", "prewarm_upload_media_previews", "list_ecommerce_tasks_sync")
MARKER = "_upload_latency_overlay_v1"


def shape(code):
    consts = tuple(shape(c) if isinstance(c, types.CodeType) else c for c in code.co_consts)
    return (code.co_name, code.co_code, consts, code.co_names, code.co_varnames)


def nested_codes(code):
    """遍历代码对象，包含历次覆盖层以压缩 marshal 字节保存的内层 main。"""
    yield code
    for value in code.co_consts:
        if isinstance(value, types.CodeType):
            yield from nested_codes(value)
        elif isinstance(value, bytes):
            try:
                inner = marshal.loads(zlib.decompress(value))
            except (ValueError, TypeError, EOFError, zlib.error):
                continue
            if isinstance(inner, types.CodeType):
                yield from nested_codes(inner)


def find_functions(code, name):
    return [item for item in nested_codes(code) if item is not code and item.co_name == name]


def git_source(rev, path):
    return subprocess.run(["git", "show", f"{rev}:{path}"], cwd=ROOT, capture_output=True, check=True).stdout.decode("utf-8")


def overlay_module():
    tree = ast.parse((ROOT / "main.py").read_text(encoding="utf-8"))
    wanted = set(CHANGED_FUNCTIONS) | set(ADDED_SYMBOLS)
    body, found = [], set()
    for node in tree.body:
        name = getattr(node, "name", None)
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
        if name in wanted:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                node.decorator_list = []  # 路由已在原 main 注册，覆盖层只提供新函数体。
            body.append(node); found.add(name)
    if found != wanted:
        raise ValueError(f"main.py 缺少补丁符号：{sorted(wanted - found)}")
    return ast.Module(body=body, type_ignores=[])


def patch_pyz(data):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("当前 Python 与冻结字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    load = lambda name: marshal.loads(zlib.decompress(data[entries[name][1]:entries[name][1] + entries[name][2]]))
    replacements = {}
    for name, path in MODULES.items():
        frozen = load(name)
        if shape(compile(git_source(BASE_REV, path), frozen.co_filename, "exec", dont_inherit=True)) != shape(frozen):
            raise ValueError(f"安装版 {name} 与基线 {BASE_REV} 不一致，拒绝整模块替换")
        replacements[name] = zlib.compress(marshal.dumps(compile((ROOT / path).read_text(encoding="utf-8"), frozen.co_filename, "exec", dont_inherit=True)), 6)
    old_main = load("main")
    if any(MARKER in item.co_names for item in nested_codes(old_main)):
        raise ValueError("安装版 main 已包含本补丁")
    base_main = compile(git_source(BASE_REV, "main.py"), old_main.co_filename, "exec", dont_inherit=True)
    for name in CHANGED_FUNCTIONS:
        frozen_fns, base_fns = find_functions(old_main, name), find_functions(base_main, name)
        if len(frozen_fns) != 1 or len(base_fns) != 1 or shape(frozen_fns[0]) != shape(base_fns[0]):
            raise ValueError(f"安装版 main.{name} 与基线不一致或存在多份定义")
    for name in ADDED_SYMBOLS:
        if find_functions(old_main, name):
            raise ValueError(f"安装版 main 已存在 {name}")
    overlay = compile(overlay_module(), old_main.co_filename, "exec", dont_inherit=True)
    wrapper = ("import marshal as _upl_m, zlib as _upl_z\n"
               f"{MARKER} = True\n"
               f"exec(_upl_m.loads(_upl_z.decompress({zlib.compress(marshal.dumps(old_main), 9)!r})))\n"
               f"_upl_previous = {{_upl_name: globals()[_upl_name] for _upl_name in {CHANGED_FUNCTIONS!r}}}\n"
               f"exec(_upl_m.loads(_upl_z.decompress({zlib.compress(marshal.dumps(overlay), 9)!r})))\n"
               "for _upl_name, _upl_fn in _upl_previous.items():\n"
               "    _upl_fn.__code__ = globals()[_upl_name].__code__\n"
               "    globals()[_upl_name] = _upl_fn\n"
               "del _upl_previous, _upl_name, _upl_fn\n")
    replacements["main"] = zlib.compress(marshal.dumps(compile(wrapper, old_main.co_filename, "exec", dont_inherit=True)), 6)
    output = io.BytesIO(data[:16]); output.seek(16)
    toc = []
    for name, (kind, position, size) in entries.items():
        chunk = replacements.get(name, data[position:position + size])
        toc.append((name, (kind, output.tell(), len(chunk)))); output.write(chunk)
    offset = output.tell(); output.write(marshal.dumps(toc)); output.seek(8); output.write(struct.pack("!i", offset))
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("original", type=Path); parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    archive = CArchiveReader(str(args.original)); original = args.original.read_bytes()
    payload = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        body = archive.extract(name)
        if name == "PYZ.pyz":
            body = patch_pyz(body)
        size = len(body)
        if compressed:
            body = zlib.compress(body, 9)
        toc.append((payload.tell(), len(body), size, compressed, kind, name)); payload.write(body)
    for option in archive.options:
        toc.append((payload.tell(), 0, 0, 0, "o", option))
    offset = payload.tell(); serialized = CArchiveWriter._serialize_toc(toc); payload.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, original[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, payload.tell() + CArchiveWriter._COOKIE_LENGTH, offset, len(serialized), version, library))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(original[:archive._start_offset] + payload.getvalue())
    after = CArchiveReader(str(args.output))
    before_pyz, after_pyz = archive.open_embedded_archive("PYZ.pyz"), after.open_embedded_archive("PYZ.pyz")
    changed = {name for name in before_pyz.toc if before_pyz.extract(name, raw=True) != after_pyz.extract(name, raw=True)}
    assert changed == set(MODULES) | {"main"}, changed
    assert set(before_pyz.toc) == set(after_pyz.toc)
    assert all(archive.extract(name) == after.extract(name) for name in archive.toc if name != "PYZ.pyz")
    print(json.dumps({"changed": sorted(changed), "other_members_unchanged": True,
                      "sha256": hashlib.sha256(args.output.read_bytes()).hexdigest()}, ensure_ascii=False))


if __name__ == "__main__":
    main()
