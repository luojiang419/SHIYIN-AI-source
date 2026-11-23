"""核对基线后定向替换一键复刻结构参考符号，保留安装版其他模块。"""
from __future__ import annotations
import argparse
import subprocess
import types
import ast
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
MODULE = "canvas_core.pose_replicate_prompts"
ALIGNMENT_MODULE = "canvas_core.pose_replicate_alignment"
TARGETS = {"PoseReplicateInputs", "create_pose_replicate_task", "gemini_reference_part", "gemini_reference_roles_anchor"}


def signature(code):
    return (code.co_code, code.co_names, code.co_varnames, tuple(signature(c) if isinstance(c, types.CodeType) else c for c in code.co_consts))


def patch_code(old, replacements, baselines, found):
    if old.co_name in TARGETS:
        if not any(signature(old) == signature(b[old.co_name]) for b in baselines):
            raise ValueError("安装版符号与基线不同，拒绝覆盖：" + old.co_name)
        found.add(old.co_name)
        return replacements[old.co_name]
    constants = []
    for value in old.co_consts:
        if isinstance(value, types.CodeType):
            value = patch_code(value, replacements, baselines, found)
        elif isinstance(value, bytes) and value[:1] == b'x':
            try:
                decoded = marshal.loads(zlib.decompress(value))
            except Exception:
                decoded = None
            if isinstance(decoded, types.CodeType):
                value = zlib.compress(marshal.dumps(patch_code(decoded, replacements, baselines, found)), 9)
        constants.append(value)
    return old.replace(co_consts=tuple(constants))


def patch_main(old):
    baseline = subprocess.check_output(['git', 'show', '04539b6b:main.py'], cwd=ROOT).decode('utf-8-sig')
    def symbols(source, level):
        code = compile(source, 'main.py', 'exec', optimize=level, dont_inherit=True)
        return {c.co_name:c for c in code.co_consts if isinstance(c, types.CodeType) and c.co_name in TARGETS}
    current = (ROOT/'main.py').read_text(encoding='utf-8-sig')
    found = set()
    result = patch_code(old, symbols(current, 1), [symbols(baseline, n) for n in (0,1,2)], found)
    if found != TARGETS:
        raise ValueError('安装版缺少目标符号：' + str(TARGETS - found))
    tree = ast.parse(current)
    contract = next(n.value for n in tree.body if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'GEMINI_REFERENCE_ROLE_CONTRACTS' for t in n.targets))
    value = ast.literal_eval(contract)['pattern_detail']
    wrapper = ("import marshal as _pattern_m, zlib as _pattern_z\n"
               f"exec(_pattern_m.loads(_pattern_z.decompress({zlib.compress(marshal.dumps(result),9)!r})))\n"
               f"GEMINI_REFERENCE_ROLE_CONTRACTS['pattern_detail'] = {value!r}\n")
    return compile(wrapper, 'main.py', 'exec', optimize=1, dont_inherit=True)



def patch_pyz(data, source):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("当前Python与冻结字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    if ALIGNMENT_MODULE in entries:
        raise ValueError('安装原件已包含预对齐模块，需明确核验新基线后再更新')
    output = io.BytesIO(data[:16]); output.seek(16)
    toc = []
    present = MODULE in entries
    baseline = subprocess.check_output(['git','show','04539b6b:canvas_core/pose_replicate_prompts.py'], cwd=ROOT).decode('utf-8-sig')
    _, pos, size = entries[MODULE]
    original = marshal.loads(zlib.decompress(data[pos:pos+size]))
    if not any(signature(original) == signature(compile(baseline, original.co_filename, 'exec', optimize=n, dont_inherit=True)) for n in (0,1,2)):
        raise ValueError('安装版复刻提示词与基线不同，拒绝覆盖')
    for name, (kind, position, size) in entries.items():
        chunk = data[position:position + size]
        if name == MODULE:
            chunk = zlib.compress(marshal.dumps(compile(source, "canvas_core/pose_replicate_prompts.py", "exec", optimize=1)), 6)
        elif name == "main":
            chunk = zlib.compress(marshal.dumps(patch_main(marshal.loads(zlib.decompress(chunk)))), 6)
        toc.append((name, (kind, output.tell(), len(chunk)))); output.write(chunk)
    if not present:
        chunk = zlib.compress(marshal.dumps(compile(source, "canvas_core/pose_replicate_prompts.py", "exec", optimize=1)), 6)
        toc.append((MODULE, (0, output.tell(), len(chunk)))); output.write(chunk)
    alignment = (ROOT/'canvas_core/pose_replicate_alignment.py').read_text(encoding='utf-8-sig')
    chunk = zlib.compress(marshal.dumps(compile(alignment, 'canvas_core/pose_replicate_alignment.py', 'exec', optimize=1)), 6)
    toc.append((ALIGNMENT_MODULE, (0, output.tell(), len(chunk)))); output.write(chunk)
    offset = output.tell(); output.write(marshal.dumps(toc)); output.seek(8); output.write(struct.pack("!i", offset))
    return output.getvalue()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("original", type=Path); p.add_argument("output", type=Path)
    args = p.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    source = (Path(__file__).resolve().parents[1] / "canvas_core/pose_replicate_prompts.py").read_text(encoding="utf-8")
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
    assert changed <= {"main", MODULE} and added == {ALIGNMENT_MODULE}
    assert set(before_pyz.toc) <= set(after_pyz.toc)
    assert all(archive.extract(name) == after.extract(name) for name in archive.toc if name != "PYZ.pyz")
    print(json.dumps({"changed": sorted(changed), "added": sorted(added), "other_members_unchanged": True, "source_sha256": hashlib.sha256(source.encode()).hexdigest(), "sha256": hashlib.sha256(args.output.read_bytes()).hexdigest()}))


if __name__ == "__main__":
    main()
