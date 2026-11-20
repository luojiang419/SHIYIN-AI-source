# -*- mode: python ; coding: utf-8 -*-

import os
import sys
import importlib.util
from pathlib import Path
import runpy
from PyInstaller.utils.hooks import collect_submodules, copy_metadata

project_root = Path(SPECPATH).resolve().parents[1]
sys.path.insert(0, str(project_root))

# 固定运行时保留原依赖；应用层 worker 必须随 backend 同步更新。
runpy.run_path(str(project_root / 'tools/video-depth-lab/scripts/build-worker-overlays.py'), run_name='__main__')

# 点击抠图运行时和 SAM 权重作为按需组件分发，不再进入全量安装器。
hiddenimports = collect_submodules("uvicorn") + collect_submodules("websockets") + collect_submodules("canvas_core.atlas") + [
    "multipart",
    "cv2",
    "numpy",
    "onnxruntime",
    "onnxruntime.capi._pybind_state",
    # 旧迁移抠图组件只保留 torch/transformers；其轻量 Python 依赖由宿主提供。
    # 不把 PyTorch、Transformers 或模型权重重新打进后端。
    "huggingface_hub",
    "huggingface_hub.hf_api",
    "huggingface_hub.file_download",
    "huggingface_hub._snapshot_download",
    "huggingface_hub.utils",
    "filelock",
    "fsspec",
    "jinja2",
    "sympy",
    "networkx",
]

# 旧迁移组件仅包含原生扩展，轻量包装层和动态子模块需在后端提供。
# 保留源码供 Torch 的 inspect 使用；不包含 torch/transformers 和模型权重。
compat_packages = ("huggingface_hub", "filelock", "fsspec", "jinja2", "sympy", "networkx", "torchgen",
                   "regex", "safetensors", "tokenizers", "tqdm")
compat_files = []
for package in compat_packages:
    package_root = Path(importlib.util.find_spec(package).origin).parent
    for path in package_root.rglob("*"):
        relative = path.relative_to(package_root)
        if path.is_file() and not any(part in {"tests", "test", "__pycache__", "benchmarks"} for part in relative.parts) and path.suffix in {".py", ".pyd", ".json", ".txt"}:
            compat_files.append((str(path), str(Path(package) / relative.parent)))
hiddenimports += ["pickletools", "filecmp", "unittest.mock", "doctest", "pstats", "cProfile", "timeit", "fractions", "statistics", "cmath"]

a = Analysis(
    [str(project_root / "backend_entry.py")],
    pathex=[str(project_root)],
    binaries=[],
    datas=[
        *compat_files,
        (str(project_root / "canvas_core/tutorial_manifest.json"), "canvas_core"),
        (str(project_root / "tools/video-depth-lab/worker-overlays/manifest.json"), "canvas_core/video_depth_workers"),
        (str(project_root / "canvas_core/optional_workers_manifest.json"), "canvas_core"),
        (str(project_root / "canvas_core/pose_gallery_manifest.json"), "canvas_core"),
        (str(project_root / "canvas_core/distribution-public-key.hex"), "canvas_core"),
        (str(project_root / "canvas_core/person_depth_manifest.json"), "canvas_core"),
        (str(project_root / "canvas_core/cutout_runtime_manifest.json"), "canvas_core"),
        (str(project_root / "canvas_core/video_depth_manifest.json"), "canvas_core"),
        (str(project_root / "canvas_core/video_depth_runtime_manifest.json"), "canvas_core"),
        (str(project_root / "canvas_core/atlas/templates"), "canvas_core/atlas/templates"),
        (str(project_root / "canvas_core/platform/migrations"), "canvas_core/platform/migrations"),
        (str(project_root / "canvas_core/platform/schemas"), "canvas_core/platform/schemas"),
        (str(project_root / "canvas_core/platform/prompts"), "canvas_core/platform/prompts"),
        *copy_metadata("huggingface-hub"),
        *copy_metadata("filelock"),
        *copy_metadata("fsspec"),
        *copy_metadata("jinja2"),
        *copy_metadata("sympy"),
        *copy_metadata("networkx"),
        *[item for name in ("PyYAML", "tqdm", "regex", "requests", "packaging", "numpy", "Pillow", "safetensors", "tokenizers", "torch") for item in copy_metadata(name)],
        (str(project_root / "skills/fashion-editorial-sequence-director"), "skills/fashion-editorial-sequence-director"),
        (str(project_root / "skills/image-prompt-polish"), "skills/image-prompt-polish"),
        (str(project_root / "skills/linkfox-expert-aigc-videogen-image-to-video"), "skills/linkfox-expert-aigc-videogen-image-to-video"),
    ],
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "pytest",
        "onnxruntime.experimental",
        "onnxruntime.transformers",
        "pandas",
        "pyarrow",
        "scipy",
        "matplotlib",
        "numba",
        "tensorflow",
        "tensorboard",
        # SAM 不使用这些可选训练/音频依赖；避免探测到半打包模块后错误导入。
        "sklearn",
        "librosa",
        "soundfile",
        "torchaudio",
        "torchcodec",
        "av",
        "timm",
        "datasets",
        "bitsandbytes",
        "accelerate",
        "torch",
        "transformers",
        "tokenizers",
        "safetensors",
    ],
    noarchive=False,
    optimize=1,
)
cpu_only_excluded_binaries = {
    "onnxruntime_providers_cuda.dll",
    "onnxruntime_providers_tensorrt.dll",
}
a.binaries = [
    item for item in a.binaries
    if item[0].replace("\\", "/").rsplit("/", 1)[-1].lower() not in cpu_only_excluded_binaries
    and not item[0].replace("\\", "/").lower().startswith("torch/")
]
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="canvas-backend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    # Tauri 用 CREATE_NO_WINDOW 启动并收集日志；保留标准流供 Uvicorn/Torch 使用。
    console=True,
    disable_windowed_traceback=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="canvas-backend",
)

# worker按实际使用设备从魔搭补齐，安装器只带固定摘要清单。
