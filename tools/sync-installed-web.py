"""把指定前端文件同步到本机安装版 app/web，保留安装版相对基线提交的版本串差异。

安装版前端与仓库 static/ 只差构建时写入的版本串（例如 `v=2.0.24`）。本工具先对比
“基线提交里的文件”和“安装版文件”，确认差异只是逐行替换，再把同样的替换套用到工作树文件上写入安装版。
写入前把安装版原件备份到 --backup；未加 --apply 时只输出计划。

用法：
python tools/sync-installed-web.py --files js/canvas.js,css/canvas.css --backup "D:/Program Files/SHIYIN AI/data/hotfix-backups/<任务>/web" [--base-rev HEAD] [--web <安装版web目录>] [--apply]

基线提交必须是安装版前端当前对应的提交（通常是上次同步后提交的 HEAD）。HTML 直接引用的脚本由后端按文件 mtime
自动换缓存键；动态加载且写死版本串的资源（如 i18n.js、theme.js 里的地址）需要在源码中同步改版本标识。
"""
from __future__ import annotations
import argparse
import difflib
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_WEB = Path(r"D:\Program Files\SHIYIN AI\app\web")


def version_value(line: str) -> str | None:
    if "v=" not in line:
        return None
    return line.split("v=", 1)[1].split("'", 1)[0].split('"', 1)[0].split("&", 1)[0]


def plan_file(rel: str, base_rev: str, web: Path):
    base = subprocess.run(["git", "show", f"{base_rev}:static/{rel}"], cwd=ROOT, capture_output=True, check=True).stdout.decode("utf-8").replace("\r\n", "\n")
    work = (ROOT / "static" / rel).read_bytes().decode("utf-8").replace("\r\n", "\n")
    installed_path = web / rel
    installed_raw = installed_path.read_bytes().decode("utf-8")
    eol = "\r\n" if "\r\n" in installed_raw else "\n"
    installed = installed_raw.replace("\r\n", "\n")
    base_lines, inst_lines = base.splitlines(keepends=True), installed.splitlines(keepends=True)
    replacements = {}
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, base_lines, inst_lines, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        if tag != "replace" or i2 - i1 != j2 - j1:
            raise SystemExit(f"{rel}: 安装版与基线的差异不是逐行替换，停止同步（基线提交可能不对）")
        replacements.update(zip(base_lines[i1:i2], inst_lines[j1:j2]))
    used, out_lines = set(), []
    for line in work.splitlines(keepends=True):
        if line in replacements:
            out_lines.append(replacements[line]); used.add(line)
        else:
            out_lines.append(line)
    output = "".join(out_lines)
    for old_line in (line for line in replacements if line not in used):
        # 本次也改动了带版本串的行：只按 v= 版本值做同样替换。
        old_v, new_v = version_value(old_line), version_value(replacements[old_line])
        if not old_v or not new_v or output.count("v=" + old_v) != 1:
            raise SystemExit(f"{rel}: 无法映射已修改行的版本串：{old_line.strip()[:120]}")
        output = output.replace("v=" + old_v, "v=" + new_v)
    if eol != "\n":
        output = output.replace("\n", eol)
    return installed_path, installed_raw, output, len(replacements)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--files", required=True, help="逗号分隔，相对 static/ 的路径")
    parser.add_argument("--backup", required=True, type=Path)
    parser.add_argument("--base-rev", default="HEAD")
    parser.add_argument("--web", type=Path, default=DEFAULT_WEB)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    report = []
    for rel in [item.strip() for item in args.files.split(",") if item.strip()]:
        installed_path, installed_raw, output, version_lines = plan_file(rel, args.base_rev, args.web)
        changed = output != installed_raw
        if args.apply and changed:
            target = args.backup / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                shutil.copy2(installed_path, target)
            installed_path.write_bytes(output.encode("utf-8"))
            assert installed_path.read_bytes() == output.encode("utf-8")
        report.append({"file": rel, "version_lines": version_lines, "changed": changed, "applied": bool(args.apply and changed),
                       "sha256": hashlib.sha256(output.encode("utf-8")).hexdigest()[:16]})
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
