"""通用冻结后端增量补丁：核对基线后整模块替换 canvas_core 模块，并以覆盖层更新 main。

适用于“已安装后端 = 某个基线提交，当前工作树在其上修改”的本机交付（任务331第二批起使用）。

- 整模块替换：--module canvas_core.accounts=canvas_core/accounts.py，可重复；替换前核对冻结模块与 --base-rev
  源码结构一致，不一致则拒绝，避免把其他任务的改动带入安装版。
- 新增模块：--add-module canvas_core.storage_upgrade=canvas_core/storage_upgrade.py，可重复；冻结包里必须
  还没有该模块，所在包必须已存在，编译路径沿用同包已有模块的目录。
- main 覆盖层：对比 --base-rev 与工作树 main.py 的顶层节点，自动得到新增导入、新增符号、修改符号。
  先原样执行已部署 main，再执行新增导入与符号定义；修改过的函数通过替换 __code__ 保留原函数对象，
  已注册的路由/中间件与其他模块持有的引用同时生效；新增的路由函数保留装饰器以完成注册。
  修改过的类或非函数语句一律拒绝，需改用整模块或人工处理。

用法：
python tools/patch-frozen-overlay-backend.py <当前 exe> <输出 exe> --base-rev <提交> --marker <标记名> [--module 名=路径 ...]
"""
from __future__ import annotations
import argparse
import __future__
import ast
import dis
import hashlib
import importlib.util
import io
import inspect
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


def shape(code):
    consts = tuple(shape(c) if isinstance(c, types.CodeType) else c for c in code.co_consts)
    return (code.co_name, code.co_code, consts, code.co_names, code.co_varnames)


def equivalent_call_conventions(left, right):
    """兼容3.12编译器对已知stdlib模块调用的两种NULL放置方式。

    仅接受LOAD_GLOBAL(NULL)+LOAD_ATTR与LOAD_GLOBAL+LOAD_ATTR(method)成对差异；
    常量、控制流、异常表、签名和其他字节仍必须一致，不放宽未知全局或星号调用。
    """
    attributes = ("co_name", "co_qualname", "co_argcount", "co_posonlyargcount", "co_kwonlyargcount",
                  "co_flags", "co_stacksize", "co_names", "co_varnames", "co_freevars", "co_cellvars", "co_exceptiontable")
    if any(getattr(left, name) != getattr(right, name) for name in attributes):
        return False
    if len(left.co_consts) != len(right.co_consts):
        return False
    for first, second in zip(left.co_consts, right.co_consts):
        if isinstance(first, types.CodeType) and isinstance(second, types.CodeType):
            if not equivalent_call_conventions(first, second):
                return False
        elif type(first) is not type(second) or first != second:
            return False
    if left.co_code == right.co_code:
        return True

    def normalized(code):
        instructions = list(dis.get_instructions(code))
        if any(item.opname == "CALL_FUNCTION_EX" for item in instructions):
            return None
        content = bytearray(code.co_code)
        for first, second in zip(instructions, instructions[1:]):
            if (first.opname == "LOAD_GLOBAL" and first.argval in {"asyncio", "os", "uuid", "mimetypes"}
                    and second.opname == "LOAD_ATTR" and (first.arg & 1, second.arg & 1) in {(1, 0), (0, 1)}):
                content[first.offset + 1] &= 254
                content[second.offset + 1] |= 1
        return bytes(content)
    first, second = normalized(left), normalized(right)
    return first is not None and second is not None and first == second


def nested_codes(code):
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


def top_level_functions(code, name):
    """只取模块级函数：覆盖层里内层 main 的直接常量，排除同名嵌套函数。"""
    found = []
    for module in nested_codes(code):
        if module.co_name != "<module>":
            continue
        found.extend(value for value in module.co_consts if isinstance(value, types.CodeType) and value.co_name == name)
    return found


def git_source(rev, path):
    return subprocess.run(["git", "show", f"{rev}:{path}"], cwd=ROOT, capture_output=True, check=True).stdout.decode("utf-8")


def compile_source(source, filename, flags=0):
    return compile(source, filename, "exec", flags=flags, dont_inherit=True)


def replace_function_code(existing, replacement, expected_code, expected_names, expected_name):
    """保留注册模块已有的functools.wraps链，只更新核对过的原始实现。"""
    target = existing
    seen = set()
    while target.__code__.co_name != expected_name and hasattr(target, '__wrapped__'):
        if id(target) in seen or len(seen) >= 16:
            raise ValueError('函数包装链循环')
        seen.add(id(target))
        target = target.__wrapped__
    if target.__code__.co_code != expected_code or target.__code__.co_names != expected_names:
        raise ValueError('运行时函数已被未知包装或改写，拒绝替换')
    target.__code__ = replacement.__code__
    return existing


def node_name(node):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return node.name
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
        return node.targets[0].id
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
        return node.target.id
    return None


def main_overlay_plan(base_source, current_source):
    base_tree, current_tree = ast.parse(base_source), ast.parse(current_source)
    base_nodes = {node_name(node): ast.dump(node) for node in base_tree.body if node_name(node)}
    base_imports = {ast.unparse(node) for node in base_tree.body if isinstance(node, (ast.Import, ast.ImportFrom))}
    base_other = sorted(ast.dump(node) for node in base_tree.body
                        if not node_name(node) and not isinstance(node, (ast.Import, ast.ImportFrom)))
    current_other = sorted(ast.dump(node) for node in current_tree.body
                           if not node_name(node) and not isinstance(node, (ast.Import, ast.ImportFrom)))
    if base_other != current_other:
        raise ValueError("main.py 存在无法覆盖的顶层语句变化")
    body, changed_functions, added, changed_values = [], [], [], []
    for node in current_tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if ast.unparse(node) not in base_imports:
                body.append(node)
            continue
        name = node_name(node)
        if not name or base_nodes.get(name) == ast.dump(node):
            continue
        if name not in base_nodes:
            body.append(node); added.append(name)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            node.decorator_list = []  # 已在原 main 注册，覆盖层只提供新函数体。
            body.append(node); changed_functions.append(name)
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            body.append(node); changed_values.append(name)
        else:
            raise ValueError(f"main.{name} 是类或复杂定义的修改，不能用覆盖层处理")
    return ast.Module(body=body, type_ignores=[]), changed_functions, added, changed_values


def patch_pyz(data, base_rev, modules, marker, added_modules=None):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("当前 Python 与冻结字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    load = lambda name: marshal.loads(zlib.decompress(data[entries[name][1]:entries[name][1] + entries[name][2]]))
    replacements = {}
    for name, path in modules.items():
        frozen = load(name)
        if shape(compile_source(git_source(base_rev, path), frozen.co_filename)) != shape(frozen):
            raise ValueError(f"安装版 {name} 与基线 {base_rev} 不一致，拒绝整模块替换")
        replacements[name] = zlib.compress(marshal.dumps(compile_source((ROOT / path).read_text(encoding="utf-8"), frozen.co_filename)), 6)
    additions = {}
    for name, path in (added_modules or {}).items():
        package, _, leaf = name.rpartition(".")
        if name in entries or not package or package not in entries:
            raise ValueError(f"新增模块 {name} 已存在或所在包不存在")
        sibling = next(item for item in entries if item.startswith(package + ".") and entries[item][0] == 0)
        filename = str(Path(load(sibling).co_filename).with_name(leaf + ".py"))
        additions[name] = zlib.compress(marshal.dumps(compile_source((ROOT / path).read_text(encoding="utf-8"), filename)), 6)
    old_main = load("main")
    if any(marker in item.co_names for item in nested_codes(old_main)):
        raise ValueError(f"安装版 main 已包含 {marker}")
    base_source = git_source(base_rev, "main.py")
    overlay_tree, changed_functions, added, changed_values = main_overlay_plan(base_source, (ROOT / "main.py").read_text(encoding="utf-8"))
    base_main = compile_source(base_source, old_main.co_filename)
    equivalent_calls = []
    future_baselines = []
    expected_runtime = {}
    for name in changed_functions:
        frozen_fns, base_fns = top_level_functions(old_main, name), top_level_functions(base_main, name)
        # 历次覆盖层按执行顺序排列，最后一份定义才是当前生效版本。
        if not frozen_fns or len(base_fns) != 1:
            raise ValueError(f"安装版 main.{name} 与基线不一致")
        expected_runtime[name] = (frozen_fns[-1].co_code, frozen_fns[-1].co_names, frozen_fns[-1].co_name)
        # 早期覆盖层继承了工具自身的future annotations。用同一编译标志重新编译
        # 基线进行完整比较，不忽略flags、指令、签名或异常表。
        future_flag = __future__.annotations.compiler_flag
        if (frozen_fns[-1].co_flags ^ base_fns[0].co_flags) == future_flag:
            flagged = compile_source(base_source, old_main.co_filename, flags=future_flag)
            base_fns = top_level_functions(flagged, name)
            future_baselines.append(name)
        if not equivalent_call_conventions(frozen_fns[-1], base_fns[0]):
            raise ValueError(f"安装版 main.{name} 与基线不一致")
        if shape(frozen_fns[-1]) != shape(base_fns[0]):
            equivalent_calls.append(name)
    for name in added:
        if top_level_functions(old_main, name):
            raise ValueError(f"安装版 main 已存在 {name}")
    overlay = compile(overlay_tree, old_main.co_filename, "exec", dont_inherit=True)
    prefix = f"_{marker}_"
    wrapper = (f"import marshal as {prefix}m, zlib as {prefix}z\n"
               f"{marker} = True\n"
               f"exec({prefix}m.loads({prefix}z.decompress({zlib.compress(marshal.dumps(old_main), 9)!r})))\n"
               f"{prefix}previous = {{name: globals()[name] for name in {tuple(changed_functions)!r}}}\n"
               f"exec({prefix}m.loads({prefix}z.decompress({zlib.compress(marshal.dumps(overlay), 9)!r})))\n"
               + inspect.getsource(replace_function_code) + '\n'
               + f"{prefix}expected = {expected_runtime!r}\n"
               f"for {prefix}name, {prefix}fn in {prefix}previous.items():\n"
               f"    globals()[{prefix}name] = replace_function_code({prefix}fn, globals()[{prefix}name], *{prefix}expected[{prefix}name])\n"
               f"del {prefix}previous\n")
    replacements["main"] = zlib.compress(marshal.dumps(compile(wrapper, old_main.co_filename, "exec", dont_inherit=True)), 6)
    output = io.BytesIO(data[:16]); output.seek(16)
    toc = []
    for name, (kind, position, size) in entries.items():
        chunk = replacements.get(name, data[position:position + size])
        toc.append((name, (kind, output.tell(), len(chunk)))); output.write(chunk)
    for name, chunk in additions.items():
        toc.append((name, (0, output.tell(), len(chunk)))); output.write(chunk)
    offset = output.tell(); output.write(marshal.dumps(toc)); output.seek(8); output.write(struct.pack("!i", offset))
    return output.getvalue(), {"changed_functions": changed_functions, "added": added, "changed_values": changed_values,
                               "equivalent_module_calls": equivalent_calls, "future_annotation_baselines": future_baselines}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("original", type=Path); parser.add_argument("output", type=Path)
    parser.add_argument("--base-rev", required=True); parser.add_argument("--marker", required=True)
    parser.add_argument("--module", action="append", default=[])
    parser.add_argument("--add-module", action="append", default=[])
    args = parser.parse_args()
    if not args.marker.isidentifier():
        raise ValueError("--marker 必须是合法标识符")
    modules = dict(item.split("=", 1) for item in args.module)
    added_modules = dict(item.split("=", 1) for item in args.add_module)
    if args.output.exists():
        raise FileExistsError(args.output)
    archive = CArchiveReader(str(args.original)); original = args.original.read_bytes()
    payload = io.BytesIO(); toc = []; plan = {}
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        body = archive.extract(name)
        if name == "PYZ.pyz":
            body, plan = patch_pyz(body, args.base_rev, modules, args.marker, added_modules)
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
    assert changed == set(modules) | {"main"}, changed
    assert set(after_pyz.toc) == set(before_pyz.toc) | set(added_modules)
    assert all(archive.extract(name) == after.extract(name) for name in archive.toc if name != "PYZ.pyz")
    print(json.dumps({"changed_members": sorted(changed), "added_members": sorted(added_modules), "main": plan, "other_members_unchanged": True,
                      "sha256": hashlib.sha256(args.output.read_bytes()).hexdigest()}, ensure_ascii=False))


if __name__ == "__main__":
    main()
