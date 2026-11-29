"""从当前安装后端生成第一批性能热路径补丁候选，只替换对应模块与作品列表函数。

替换内容（任务331）：
- canvas_core.ai_set_service：/live 无分享时不写库，SQLite 访问移出事件循环；
- canvas_core.maintenance：缓存裁剪跳过宿主管理的 WebView2 配置目录；
- main：作品列表快照去掉内联 base64 参考图（追加覆盖层，保留已部署 main 原样执行）。

用法：python tools/patch-perf-hotpath-backend.py <当前 lw-canvas-backend.exe> <新输出 exe>
替换前会核对冻结模块与当前分支修改前的源码结构一致，避免把其他任务的改动带入安装版。
"""
from __future__ import annotations
import argparse
import ast
import hashlib
import io
import importlib.util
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
BASE_REV = "403be51d"
MODULES = {
    "canvas_core.ai_set_service": "canvas_core/ai_set_service.py",
    "canvas_core.maintenance": "canvas_core/maintenance.py",
}
MAIN_FUNCTIONS = ("compact_work_list_references", "works_list_snapshot", "list_generated_works_sync")
MARKER = "_perf_hotpath_overlay_v1"


def shape(code):
    """去掉行号与文件名后的结构比较，用于确认冻结模块与基线源码一致。"""
    consts = tuple(shape(c) if isinstance(c, types.CodeType) else c for c in code.co_consts)
    return (code.co_name, code.co_code, consts, code.co_names, code.co_varnames)


def find_function(code, name):
    for value in code.co_consts:
        if isinstance(value, types.CodeType):
            if value.co_name == name:
                return value
            found = find_function(value, name)
            if found:
                return found
    return None


def git_source(rev, path):
    return subprocess.run(["git", "show", f"{rev}:{path}"], cwd=ROOT, capture_output=True, check=True).stdout.decode("utf-8")


def overlay_source():
    tree = ast.parse((ROOT / "main.py").read_text(encoding="utf-8"))
    nodes = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in MAIN_FUNCTIONS]
    if sorted(node.name for node in nodes) != sorted(MAIN_FUNCTIONS):
        raise ValueError("main.py 中作品列表补丁函数缺失")
    return ast.Module(body=nodes, type_ignores=[])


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
        source = (ROOT / path).read_text(encoding="utf-8")
        replacements[name] = zlib.compress(marshal.dumps(compile(source, frozen.co_filename, "exec", dont_inherit=True)), 6)
    old_main = load("main")
    if MARKER in old_main.co_names:
        raise ValueError("安装版 main 已包含本补丁")
    base_main = compile(git_source(BASE_REV, "main.py"), old_main.co_filename, "exec", dont_inherit=True)
    for name in ("list_generated_works_sync", "all_works_with_canvas"):
        frozen_fn, base_fn = find_function(old_main, name), find_function(base_main, name)
        if not frozen_fn or not base_fn or shape(frozen_fn) != shape(base_fn):
            raise ValueError(f"安装版 main.{name} 与基线不一致")
    overlay = compile(overlay_source(), old_main.co_filename, "exec", dont_inherit=True)
    wrapper = ("import marshal as _perf_m, zlib as _perf_z\n"
               f"{MARKER} = True\n"
               f"exec(_perf_m.loads(_perf_z.decompress({zlib.compress(marshal.dumps(old_main), 9)!r})))\n"
               f"exec(_perf_m.loads(_perf_z.decompress({zlib.compress(marshal.dumps(overlay), 9)!r})))\n")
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
