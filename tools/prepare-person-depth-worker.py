"""为常规后端构建补齐已发布且通过固定 SHA-256 校验的人物深度程序。"""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from canvas_core.person_depth_client import PERSON_DEPTH_WORKER_512_SHA256

WORKER_NAME = "person-depth-worker-512.exe"
DEFAULT_SOURCE = ROOT / "dist/person-depth-worker-overlay" / WORKER_NAME


def verified(path: Path) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == PERSON_DEPTH_WORKER_512_SHA256


def prepare_worker(backend: Path, source: Path | None = None) -> Path:
    target = Path(backend) / "worker-overlays" / WORKER_NAME
    if source is None and verified(target):
        return target
    if source is None:
        configured = os.getenv("CANVAS_PERSON_DEPTH_WORKER_BUILD_SOURCE", "").strip()
        source = Path(configured).expanduser() if configured else DEFAULT_SOURCE
    if not verified(source):
        raise ValueError(
            f"人物深度 worker 构建资源缺失或 SHA-256 不匹配：{source}。"
            "请使用已发布的显存释放版程序，通过 --source 或 "
            "CANVAS_PERSON_DEPTH_WORKER_BUILD_SOURCE 指定；不得使用旧版程序或跳过校验。"
        )
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        shutil.copyfile(source, temporary)
        if not verified(temporary):
            raise ValueError("人物深度 worker 构建复制校验失败")
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend-dir", required=True, type=Path)
    parser.add_argument("--source", type=Path)
    args = parser.parse_args()
    print(prepare_worker(args.backend_dir, args.source))
