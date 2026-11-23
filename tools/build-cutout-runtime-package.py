"""Build the optional click-cutout runtime archive and update its verified manifest.

The archive is intentionally excluded from the desktop installer. Publish the
generated archive to ModelScope and import the same file into the LAN center.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import shutil
import site
import sysconfig
import zipfile
from pathlib import Path

from huggingface_hub import snapshot_download
from packaging.requirements import Requirement


MODEL_ID = "facebook/sam-vit-base"
MODEL_REVISION = "70c1a07f894ebb5b307fd9eaaee97b9dfc16068f"
MODELSCOPE_REPO = "jiangjiang419/shiyin-cutout-runtime"
ARCHIVE_NAME = "shiyin-cutout-runtime-1.0.0-windows-x64.zip"
RUNTIME_DISTRIBUTIONS = ("torch", "transformers", "tokenizers", "safetensors", "huggingface-hub")


def digest(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=Path("dist/cutout-runtime"))
    parser.add_argument("--manifest", type=Path, default=Path("canvas_core/cutout_runtime_manifest.json"))
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    staging = output / "staging"
    shutil.rmtree(staging, ignore_errors=True)
    site_root = Path(sysconfig.get_paths()["purelib"])
    package_root = staging / "site-packages"
    package_root.mkdir(parents=True)
    pending = list(RUNTIME_DISTRIBUTIONS)
    copied: set[str] = set()
    while pending:
        name = pending.pop()
        try:
            distribution = importlib.metadata.distribution(name)
        except importlib.metadata.PackageNotFoundError as error:
            raise RuntimeError(f"抠图运行时缺少必需依赖：{name}") from error
        normalized = distribution.metadata["Name"].lower()
        if normalized in copied:
            continue
        copied.add(normalized)
        for requirement in distribution.requires or []:
            parsed = Requirement(requirement)
            if parsed.marker is None or parsed.marker.evaluate({"extra": ""}):
                pending.append(parsed.name)
        for relative in distribution.files or []:
            source = site_root / relative
            if source.is_file():
                target = package_root / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
    for package in ("torch", "transformers", "tokenizers", "safetensors", "huggingface_hub"):
        source = site_root / package
        if source.is_dir():
            shutil.copytree(source, package_root / package, dirs_exist_ok=True)
    model_root = Path(snapshot_download(MODEL_ID, revision=MODEL_REVISION, local_files_only=True))
    model_target = staging / "models" / "sam-vit-base"
    model_target.mkdir(parents=True)
    for name in ("config.json", "preprocessor_config.json", "model.safetensors"):
        shutil.copy2(model_root / name, model_target / name)
    ready = staging / "runtime" / "ready.marker"
    ready.parent.mkdir(parents=True)
    ready.write_text("cutout-runtime-1.0.0\n", encoding="ascii")
    archive = output / ARCHIVE_NAME
    # GPU DLLs and model weights are already compressed; storing avoids hours of
    # CPU work when preparing the optional distribution component.
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_STORED) as bundle:
        for path in sorted(staging.rglob("*")):
            if path.is_file():
                bundle.write(path, path.relative_to(staging).as_posix())
    payload = {
        "schema_version": 1, "component": "cutout-runtime", "version": "1.0.0", "enabled": True,
        "message": "点击抠图运行时尚未安装，将在首次使用时自动下载",
        "license_notice": "SAM: Apache-2.0; PyTorch: BSD-style licenses.",
        "required_free_bytes": archive.stat().st_size * 2,
        "command": ["runtime/ready.marker"],
        "required_paths": ["runtime/ready.marker", "models/sam-vit-base/config.json", "models/sam-vit-base/model.safetensors", "models/sam-vit-base/preprocessor_config.json",
                           *[f"site-packages/{name}/__init__.py" for name in ("torch", "transformers", "tokenizers", "safetensors", "huggingface_hub")]],
        "packages": [{"id": "windows-x64", "size": archive.stat().st_size, "sha256": digest(archive),
                      "domestic_url": f"https://modelscope.cn/models/{MODELSCOPE_REPO}/resolve/master/{ARCHIVE_NAME}", "official_url": ""}],
    }
    args.manifest.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (output / "manifest.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (output / "packages.json").write_text(json.dumps({"archive": archive.name, "size": archive.stat().st_size, "sha256": digest(archive)}, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"archive": str(archive), "manifest": str(args.manifest), "size": archive.stat().st_size, "sha256": digest(archive)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
