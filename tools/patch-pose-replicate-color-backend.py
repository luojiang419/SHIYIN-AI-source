"""定向更新复刻颜色规则与两处结果处理函数，增补受限追色并保留其他冻结模块。"""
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
MODULE = "canvas_core.pose_replicate_prompts"
RELATIVE = "canvas_core/pose_replicate_prompts.py"
COLOR_MODULE = "canvas_core.pose_replicate_color"
TARGETS = {"apply_pose_fabric_enhancement", "build_online_image_result"}


def signature(code):
    return (code.co_code, code.co_names, code.co_varnames,
            tuple(signature(value) if isinstance(value, types.CodeType) else value for value in code.co_consts))


def functions(code):
    found = {}
    def visit(value):
        if isinstance(value, types.CodeType):
            if value.co_name in TARGETS:
                found[value.co_name] = value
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
    return found


def patch_main(code, baseline):
    old = functions(code)
    baselines = [functions(compile(baseline, code.co_filename, 'exec', optimize=level, dont_inherit=True)) for level in (0, 1, 2)]
    if set(old) != TARGETS or not all(any(signature(old[name]) == signature(candidate[name]) for candidate in baselines) for name in TARGETS):
        raise ValueError('安装版生成结果处理函数与基线不同，拒绝覆盖其他修改')
    current = (ROOT/'main.py').read_text(encoding='utf-8-sig')
    tree = ast.parse(current)
    replacements = '\n\n'.join(ast.get_source_segment(current, node) for node in tree.body
                                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in TARGETS)
    assert set(functions(compile(replacements, 'main.py', 'exec', dont_inherit=True))) == TARGETS
    wrapper = ('import marshal as _pose_m, zlib as _pose_z\n'
               f'exec(_pose_m.loads(_pose_z.decompress({zlib.compress(marshal.dumps(code), 9)!r})))\n'
               f'exec({replacements!r})\n')
    return compile(wrapper, code.co_filename, 'exec', optimize=1, dont_inherit=True)


def patch_pyz(data, baseline, baseline_main):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("当前Python与安装后端字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    if MODULE not in entries:
        raise ValueError("安装后端缺少一键复刻提示词模块")
    if COLOR_MODULE in entries:
        raise ValueError('安装版已包含追色模块，必须明确核对新基线后再更新')
    output = io.BytesIO(data[:16]); output.seek(16); toc = []
    for name, (kind, position, length) in entries.items():
        chunk = data[position:position + length]
        if name == MODULE:
            original = marshal.loads(zlib.decompress(chunk))
            if not any(signature(original) == signature(compile(baseline, original.co_filename, "exec", optimize=level, dont_inherit=True)) for level in (0, 1, 2)):
                raise ValueError("安装版一键复刻模块与基线不同，拒绝覆盖其他修改")
            current = (ROOT / RELATIVE).read_text(encoding="utf-8-sig")
            chunk = zlib.compress(marshal.dumps(compile(current, original.co_filename, "exec", optimize=1, dont_inherit=True)), 6)
        elif name == 'main':
            chunk = zlib.compress(marshal.dumps(patch_main(marshal.loads(zlib.decompress(chunk)), baseline_main)), 6)
        toc.append((name, (kind, output.tell(), len(chunk)))); output.write(chunk)
    source = (ROOT/'canvas_core/pose_replicate_color.py').read_text(encoding='utf-8-sig')
    chunk = zlib.compress(marshal.dumps(compile(source, 'canvas_core/pose_replicate_color.py', 'exec', optimize=1, dont_inherit=True)), 6)
    toc.append((COLOR_MODULE, (0, output.tell(), len(chunk)))); output.write(chunk)
    position = output.tell(); output.write(marshal.dumps(toc)); output.seek(8); output.write(struct.pack("!i", position))
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--baseline-ref", default="HEAD")
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    baseline = subprocess.check_output(["git", "show", args.baseline_ref + ":" + RELATIVE], cwd=ROOT).decode("utf-8-sig")
    baseline_main = subprocess.check_output(['git', 'show', args.baseline_ref + ':main.py'], cwd=ROOT).decode('utf-8-sig')
    before = args.original.read_bytes(); archive = CArchiveReader(str(args.original)); payload = io.BytesIO(); toc = []
    for name, (_, _, _, compressed, kind) in archive.toc.items():
        body = archive.extract(name)
        if name == "PYZ.pyz":
            body = patch_pyz(body, baseline, baseline_main)
        size = len(body)
        if compressed:
            body = zlib.compress(body, 9)
        toc.append((payload.tell(), len(body), size, compressed, kind, name)); payload.write(body)
    for option in archive.options:
        toc.append((payload.tell(), 0, 0, 0, "o", option))
    position = payload.tell(); serialized = CArchiveWriter._serialize_toc(toc); payload.write(serialized)
    magic, _, _, _, version, library = struct.unpack(CArchiveWriter._COOKIE_FORMAT, before[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT, magic, payload.tell() + CArchiveWriter._COOKIE_LENGTH, position, len(serialized), version, library))
    args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_bytes(before + payload.getvalue())
    after = CArchiveReader(str(args.output)); old_pyz = archive.open_embedded_archive("PYZ.pyz"); new_pyz = after.open_embedded_archive("PYZ.pyz")
    changed = {name for name in old_pyz.toc if old_pyz.extract(name, raw=True) != new_pyz.extract(name, raw=True)}
    assert changed == {MODULE, 'main'} and set(new_pyz.toc) - set(old_pyz.toc) == {COLOR_MODULE}
    assert all(archive.extract(name) == after.extract(name) for name in archive.toc if name != "PYZ.pyz")
    assert args.output.read_bytes().startswith(before)
    report = {"changed_modules": sorted(changed), "added_modules": [COLOR_MODULE], "replaced_main_functions": sorted(TARGETS), "other_members_unchanged": True, "running_archive_prefix_preserved": True,
              "before_sha256": hashlib.sha256(before).hexdigest(), "after_sha256": hashlib.sha256(args.output.read_bytes()).hexdigest()}
    args.output.with_suffix(".json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
