"""打包可独立打开的教程；只包含白名单静态资源，不带用户数据。"""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "static" / "tutorial"


def build():
    targets = ["index.html", "style.css", "app.js", "catalog.js", "使用说明.txt",
               "assets/logo.png", "assets/editorial.jpg"]
    output = SOURCE / "shiyin-tutorial.zip"
    with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name in targets:
            archive.write(SOURCE / name, name)
    with ZipFile(output) as archive:
        assert archive.testzip() is None
        assert set(archive.namelist()) == set(targets)
    print(f"教程离线包：{output} ({output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build()
