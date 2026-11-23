"""验证全量分发目录不包含用户数据，且具备首次账号引导与必要运行组件。"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from PyInstaller.archive.readers import CArchiveReader


def verify(stage: Path, version: str) -> dict:
    stage = stage.resolve(strict=True)
    required = ["SHIYIN AI.exe", "app/VERSION", "app/web/login.html", "app/web/index.html",
                "app/backend/canvas-backend/canvas-backend.exe", "README.md", "LICENSE"]
    for relative in required:
        file = stage / relative
        if not file.is_file() or not file.stat().st_size:
            raise ValueError(f"缺少分发文件：{relative}")
    if (stage / "app/VERSION").read_text(encoding="utf-8").strip() != version:
        raise ValueError("分发目录版本不一致")
    if (stage / "data").exists():
        raise ValueError("正式分发目录不能包含用户 data 目录")
    forbidden = {"accounts.db", "canvas.db", "secrets.env", ".env", "fixed-models.json"}
    files = [file for file in stage.rglob("*") if file.is_file()]
    leaked = [file.relative_to(stage).as_posix() for file in files if file.name.lower() in forbidden]
    if leaked:
        raise ValueError(f"分发目录包含用户或分发中心数据：{leaked}")
    login = (stage / "app/web/login.html").read_text(encoding="utf-8")
    for marker in ("/api/account/setup", "confirmPassword", "首次在软件本机注册", "后续启动无需再登录"):
        if marker not in login:
            raise ValueError(f"缺少首次账号引导：{marker}")
    archive = CArchiveReader(str(stage / "app/backend/canvas-backend/canvas-backend.exe"))
    python_archive = archive.open_embedded_archive("PYZ.pyz")
    python_modules = python_archive.toc
    for module in ("main", "canvas_core.accounts", "canvas_core.ccswitch_import"):
        if module not in python_modules:
            raise ValueError(f"后端缺少模块：{module}")
    # 抠图运行时和 SAM 权重是首次使用时下载的独立组件，不能重新混入基准安装包。
    # tokenizers/safetensors的轻量兼容层供旧迁移组件使用；完整推理栈和权重仍按需下载。
    forbidden_runtime = ("torch", "transformers")
    internal = stage / "app/backend/canvas-backend/_internal"
    bundled_runtime = [name for name in forbidden_runtime if (internal / name).exists()]
    if bundled_runtime:
        raise ValueError(f"安装包仍包含按需抠图运行时：{bundled_runtime}")
    if (internal / "models" / "sam-vit-base").exists():
        raise ValueError("安装包仍包含按需 SAM 模型")
    if "LOCAL_VISION_BUILTIN_API_KEY" in python_archive.extract("main").co_names:
        raise ValueError("冻结后端仍包含预置服务密钥")
    gallery = stage / 'app/web/assets/pose-gallery/library'
    if gallery.exists():
        raise ValueError('安装包仍包含按需参考图库')
    for name in ('pose_gallery_manifest.json', 'optional_workers_manifest.json'):
        manifest_path = internal / 'canvas_core' / name
        if not manifest_path.is_file():
            raise ValueError('缺少按需资源清单：' + name)
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        for entry in manifest.get('packages', manifest.get('workers', {})).values():
            if not entry.get('sha256') or not str(entry.get('url', '')).startswith('https://modelscope.cn/'):
                raise ValueError('按需资源清单无效：' + name)
    for binary in (stage / 'app/backend').rglob('*.exe'):
        if binary.name in {'person-depth-worker-512.exe', 'cpu.exe', 'cuda126.exe', 'cuda128.exe'}:
            raise ValueError('安装包仍包含按需深度worker：' + str(binary))
    return {"version": version, "file_count": len(files), "bytes": sum(file.stat().st_size for file in files),
            "no_user_data": True, "account_onboarding": True, "backend_modules": True,
            "cutout_runtime_on_demand": True, 'gallery_on_demand': True, 'depth_workers_on_demand': True, "result": "pass"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--version", required=True)
    args = parser.parse_args()
    print(json.dumps(verify(args.stage, args.version), ensure_ascii=False))
