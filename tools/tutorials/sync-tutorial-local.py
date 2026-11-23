"""仅同步教程与三个工作台入口；保留安装目录和 app/web 的其他改动。"""
import hashlib
import json
import re
import shutil
from datetime import datetime
from pathlib import Path
from tutorial_assets import tutorial_files

ROOT = Path(__file__).resolve().parents[2]
INSTALL = Path(r"D:\Program Files\SHIYIN AI")
BUTTON = '''                <button class="side-pill" onclick="switchUI(this, 'tutorial')" type="button" title="拾影学堂 · 使用教程">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h6a4 4 0 0 1 3 2 4 4 0 0 1 3-2h6v16h-6a4 4 0 0 0-3 1 4 4 0 0 0-3-1H3zM12 6v15"></path></svg>
                    <span class="side-pill-text">使用教程</span>
                </button>'''
FRAME = '            <iframe id="frame-tutorial" title="拾影学堂 · 使用教程" data-src="/static/tutorial/index.html?v=20261030.1" loading="lazy" scrolling="yes"></iframe>'


def with_entry(raw: bytes) -> bytes:
    text = raw.decode("utf-8")
    newline = "\r\n" if "\r\n" in text else "\n"
    if 'id="frame-tutorial"' in text:
        assert "'tutorial'" in re.search(r"const PAGE_IDS = (\[.*?\]);", text).group(1)
        assert "switchUI(this, 'tutorial')" in text
        return raw
    for marker in ['            <div class="side-actions">', '        <main class="stage">']:
        assert text.count(marker) == 1, f"主页面锚点缺失或重复：{marker}"
    text = text.replace('            <div class="side-actions">',
                        '            <div class="side-actions">' + newline + BUTTON.replace("\n", newline), 1)
    text = text.replace('        <main class="stage">', '        <main class="stage">' + newline + FRAME, 1)
    text, count = re.subn(r"const PAGE_IDS = (\[.*?)(\];)", r"const PAGE_IDS = \1,'tutorial'\2", text, count=1)
    assert count == 1, "未找到工作台路由清单"
    return text.encode("utf-8")


def main():
    assert (INSTALL / "SHIYIN AI.exe").is_file(), "未发现预期安装位置"
    web = INSTALL / "app" / "web"
    assert (web / "index.html").is_file()
    # 先计算所有修改，验证通过之后才写入任何安装文件。
    destinations = [ROOT / "app" / "web", web]
    patches = [(target, with_entry((target / "index.html").read_bytes())) for target in destinations]
    source = ROOT / "static" / "tutorial"
    files = tutorial_files(source) + ["shiyin-tutorial.zip"]
    assert all((source / name).is_file() for name in files)
    backup = INSTALL / "backup" / ("tutorial-center-" + datetime.now().strftime("%Y%m%d-%H%M%S"))
    backup.mkdir(parents=True, exist_ok=False)
    shutil.copy2(web / "index.html", backup / "index.html")
    for name in files:
        old = web / "tutorial" / name
        if old.is_file():
            saved = backup / "tutorial" / name
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(old, saved)
    for target, patched in patches:
        for name in files:
            dest = target / "tutorial" / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source / name, dest)
            assert hashlib.sha256(dest.read_bytes()).digest() == hashlib.sha256((source / name).read_bytes()).digest()
        if (target / "index.html").read_bytes() != patched:
            (target / "index.html").write_bytes(patched)
    report = {"install": str(INSTALL), "backup": str(backup), "files": files,
              "scope": "仅教程文件与主页面入口，未改动用户数据、后端、宿主与固定模型"}
    (backup / "sync-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
