"""从项目根目录检查归档布局、索引链接和迁移后的开发脚本。"""
from __future__ import annotations

import ast
import json
from pathlib import Path
import re
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]


def verify() -> None:
    mapping = json.loads((ROOT / "文档/目录迁移映射.json").read_text(encoding="utf-8"))["moves"]
    errors: list[str] = []
    # Git worktree 的 .git 是元数据文件，普通 checkout 中则是目录。
    root_files = {".git", ".gitignore", "AGENTS.md", "CLAUDE.local.md", "README.md", "LICENSE", "VERSION",
                  "main.py", "backend_entry.py", "package.json", "package-lock.json", "pytest.ini",
                  "skills-lock.json", "SHIYIN AI.exe"}
    for path in ROOT.iterdir():
        if path.is_file() and path.name not in root_files and not path.name.startswith(".env"):
            errors.append(f"根目录出现未归类文件：{path.name}")
    for old, new in mapping.items():
        if (ROOT / old).exists():
            errors.append(f"旧位置重新出现：{old}")
        if not (ROOT / new).exists() and not new.startswith("本地资料/"):
            errors.append(f"迁移目标不存在：{new}")
    indexes = [ROOT / "README.md", ROOT / "开发任务/README.md", ROOT / "避坑指南/README.md",
               ROOT / "tools/README.md", ROOT / "tools/plugins/README.md",
               ROOT / "tools/tutorials/README.md", ROOT / "skills/README.md"]
    indexes += list((ROOT / "文档").rglob("README.md"))
    indexes += [ROOT / "文档/开发指南/教程开发.md", ROOT / "文档/根目录布局.md",
                ROOT / "config/README.md", ROOT / "installer/pyinstaller/README.md",
                ROOT / "tools/bootstrap/README.md", ROOT / "CLI/README.md",
                ROOT / "CLI/macos/launcher/README.md"]
    links = 0
    for path in indexes:
        if not path.is_file():
            errors.append(f"缺少索引：{path.relative_to(ROOT)}")
            continue
        text = path.read_text(encoding="utf-8")
        for match in re.finditer(r"!?\[[^\]\n]*\]\((?:<([^>]+)>|([^\s)]+))\)", text):
            url = match[1] or match[2]
            if url.startswith(("#", "http:", "https:", "mailto:", "codex:", "app:")):
                continue
            target = (path.parent / unquote(url.split("#", 1)[0])).resolve()
            # 本地资料不会随源码克隆，允许索引保留指向本机材料的入口。
            if not target.exists() and not target.is_relative_to(ROOT / "本地资料"):
                errors.append(f"失效链接：{path.relative_to(ROOT)} → {url}")
            links += 1
    scripts = list((ROOT / "tools/tutorials").glob("*.py"))
    scripts += list((ROOT / "tools/plugins").rglob("*.py"))
    scripts += list((ROOT / "installer/pyinstaller").glob("*.spec"))
    for path in scripts:
        try:
            ast.parse(path.read_text(encoding="utf-8-sig"), filename=str(path))
        except SyntaxError as exc:
            errors.append(f"脚本语法错误：{path.relative_to(ROOT)}：{exc}")
    if errors:
        raise SystemExit("\n".join(errors))
    print(f"布局检查通过：{len(mapping)} 项迁移、{len(indexes)} 个索引/指南、{links} 个链接、{len(scripts)} 个 Python 脚本")


if __name__ == "__main__":
    verify()
