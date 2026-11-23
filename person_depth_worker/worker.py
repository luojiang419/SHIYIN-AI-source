from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import sys
import tempfile
import threading
import traceback
import types
from pathlib import Path
from typing import Any


WORKER_VERSION = "1.0.0"
PROTOCOL_VERSION = 1
DEPTH_INPUT_SIZE = 1078
MASK_INPUT_SIZE = 512
MODEL_IDLE_TIMEOUT_SECONDS = 300.0
TRUSTED_BIREFNET_FILES = {
    "BiRefNet_config.py": "e7b8c2a74f6cea6a59553d517f71d47f2c1d90e670a13416af17c25fe2f3dc52",
    "birefnet.py": "208771ae626f653d64128fbf2d6ac9f8e645c5cc5e286258a73ec3322bbfe5ef",
    "config.json": "c97ea21569daf66b205491a4635147dd3bc42c7c168b89d7d75b53f67ef548ae",
}


def validate_trusted_birefnet_code(
    model_path: Path,
    expected_hashes: dict[str, str] = TRUSTED_BIREFNET_FILES,
) -> None:
    root = Path(model_path).resolve()
    for relative, expected in expected_hashes.items():
        path = (root / relative).resolve()
        try:
            path.relative_to(root)
        except ValueError as exc:
            raise RuntimeError(f"BiRefNet 受信文件路径越界：{relative}") from exc
        if not path.is_file():
            raise RuntimeError(f"BiRefNet 受信文件缺失：{relative}")
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if not hmac.compare_digest(actual, expected):
            raise RuntimeError(f"BiRefNet 受信文件 SHA-256 不匹配：{relative}")


def install_birefnet_inference_compat() -> None:
    """Provide the training-only Kornia symbol without importing Kornia's JIT modules."""

    if "kornia.filters" in sys.modules:
        return
    package = types.ModuleType("kornia")
    package.__path__ = []
    filters = types.ModuleType("kornia.filters")

    def training_only_laplacian(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("BiRefNet worker 仅支持推理，不能调用训练期 Laplacian 分支")

    filters.laplacian = training_only_laplacian
    package.filters = filters
    sys.modules["kornia"] = package
    sys.modules["kornia.filters"] = filters


class PersonDepthEngine:
    def __init__(self, component_root: Path) -> None:
        self.component_root = Path(component_root).resolve()
        self.depth_model_path = self.component_root / "models" / "depth-anything-v2-large"
        self.mask_model_path = self.component_root / "models" / "birefnet"
        self._depth_processor = None
        self._depth_model = None
        self._mask_model = None
        self._device = None
        self._dtype = None
        self._model_lock = threading.RLock()
        self._idle_timer = None
        self._cache_generation = 0

    def _cancel_idle_unload(self) -> None:
        self._cache_generation += 1
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _unload_if_idle(self, generation: int | None = None) -> None:
        with self._model_lock:
            if generation is not None and generation != self._cache_generation:
                return
            self._idle_timer = None
            self._depth_processor = None
            self._depth_model = None
            self._mask_model = None
            self._device = None
            self._dtype = None
        import gc
        gc.collect()

    def _release_gpu_and_schedule_unload(self) -> None:
        import gc
        import torch

        with self._model_lock:
            for model in (self._depth_model, self._mask_model):
                if model is not None:
                    model.to("cpu")
            self._device = torch.device("cpu")
            self._dtype = torch.float32
            self._cancel_idle_unload()
            generation = self._cache_generation
            self._idle_timer = threading.Timer(
                MODEL_IDLE_TIMEOUT_SECONDS, self._unload_if_idle, args=(generation,)
            )
            self._idle_timer.daemon = True
            self._idle_timer.start()
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def _load(self) -> None:
        self._cancel_idle_unload()
        if self._depth_model is not None:
            import torch
            target = torch.device("cuda" if torch.cuda.is_available() else "cpu")
            dtype = torch.float16 if target.type == "cuda" else torch.float32
            self._depth_model.to(device=target, dtype=dtype)
            self._mask_model.to(device=target, dtype=dtype)
            self._device, self._dtype = target, dtype
            return
        import torch
        from transformers import AutoImageProcessor, AutoModelForDepthEstimation, AutoModelForImageSegmentation

        if not self.depth_model_path.is_dir() or not self.mask_model_path.is_dir():
            raise RuntimeError("person-depth 模型目录不完整")
        validate_trusted_birefnet_code(self.mask_model_path)
        install_birefnet_inference_compat()
        self._device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self._dtype = torch.float16 if self._device.type == "cuda" else torch.float32
        self._depth_processor = AutoImageProcessor.from_pretrained(
            self.depth_model_path,
            local_files_only=True,
        )
        self._depth_processor.size = {"height": DEPTH_INPUT_SIZE, "width": DEPTH_INPUT_SIZE}
        self._depth_model = AutoModelForDepthEstimation.from_pretrained(
            self.depth_model_path,
            local_files_only=True,
            dtype=self._dtype,
        ).to(self._device).eval()
        self._mask_model = AutoModelForImageSegmentation.from_pretrained(
            self.mask_model_path,
            local_files_only=True,
            trust_remote_code=True,
            dtype=self._dtype,
        ).to(self._device).eval()

    @staticmethod
    def _normalize_foreground_depth(depth, mask):
        import numpy as np

        foreground = depth[mask > 0.5]
        if foreground.size < 16:
            foreground = depth.reshape(-1)
        low, high = np.percentile(foreground, (1.0, 99.0))
        return np.clip((depth - low) / max(float(high - low), 1e-6), 0.0, 1.0).astype(np.float32)

    def estimate(self, input_path: Path, output_path: Path, bit_depth: int) -> dict[str, int]:
        import cv2
        import numpy as np
        import torch
        from PIL import Image, ImageOps
        from torchvision.transforms import Compose, Normalize, Resize, ToTensor

        if bit_depth not in {8, 16}:
            raise ValueError("bit_depth 只支持 8 或 16")
        with self._model_lock:
            self._load()
        inputs = pixel_values = prediction = tensor = logits = None
        try:
            with Image.open(input_path) as source:
                image = ImageOps.exif_transpose(source).convert("RGB")
                image.load()
            inputs = self._depth_processor(images=image, return_tensors="pt")
            pixel_values = inputs["pixel_values"].to(device=self._device, dtype=self._dtype)
            with torch.inference_mode():
                if self._device.type == "cuda":
                    with torch.autocast(device_type="cuda", dtype=torch.float16):
                        prediction = self._depth_model(pixel_values=pixel_values).predicted_depth
                else:
                    prediction = self._depth_model(pixel_values=pixel_values).predicted_depth
            depth = torch.nn.functional.interpolate(
                prediction.unsqueeze(1), size=(image.height, image.width), mode="bicubic", align_corners=False,
            ).squeeze().float().cpu().numpy()

            transform = Compose([
                Resize((MASK_INPUT_SIZE, MASK_INPUT_SIZE)), ToTensor(),
                Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
            ])
            tensor = transform(image).unsqueeze(0).to(device=self._device, dtype=self._dtype)
            with torch.inference_mode():
                if self._device.type == "cuda":
                    with torch.autocast(device_type="cuda", dtype=torch.float16):
                        logits = self._mask_model(tensor)[-1]
                else:
                    logits = self._mask_model(tensor)[-1]
            mask = torch.sigmoid(logits)[0, 0].float().cpu().numpy()
            mask = np.clip(cv2.resize(mask, (image.width, image.height), interpolation=cv2.INTER_CUBIC), 0.0, 1.0)
            normalized = self._normalize_foreground_depth(depth, mask)
            person_depth = normalized * np.clip((mask - 0.03) / 0.92, 0.0, 1.0)
            maximum = 65535 if bit_depth == 16 else 255
            encoded_data = np.round(person_depth * maximum).astype(np.uint16 if bit_depth == 16 else np.uint8)
            success, encoded = cv2.imencode(".png", encoded_data)
            if not success:
                raise RuntimeError("高精度人物深度 PNG 编码失败")
            output_path.parent.mkdir(parents=True, exist_ok=True)
            encoded.tofile(output_path)
            return {"width": image.width, "height": image.height, "bit_depth": bit_depth}
        finally:
            inputs = pixel_values = prediction = tensor = logits = None
            self._release_gpu_and_schedule_unload()

    def smoke(self) -> None:
        from PIL import Image

        with tempfile.TemporaryDirectory(prefix="person-depth-smoke-") as temp_root:
            root = Path(temp_root)
            source = root / "input.png"
            output = root / "output.png"
            Image.new("RGB", (64, 96), (127, 127, 127)).save(source)
            result = self.estimate(source, output, 8)
            if result["width"] != 64 or result["height"] != 96 or not output.is_file():
                raise RuntimeError("person-depth smoke 输出不符合协议")


def write_response(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def run_stdio(engine: PersonDepthEngine) -> int:
    for line in sys.stdin:
        request_id = ""
        try:
            request = json.loads(line)
            request_id = str(request.get("id") or "")
            operation = str(request.get("op") or "")
            if operation == "shutdown":
                return 0
            if operation == "hello":
                write_response(
                    {
                        "id": request_id,
                        "ok": True,
                        "worker_version": WORKER_VERSION,
                        "protocol_version": PROTOCOL_VERSION,
                    }
                )
                continue
            if operation == "smoke":
                engine.smoke()
                write_response({"id": request_id, "ok": True})
                continue
            if operation != "estimate":
                raise ValueError("不支持的 worker 操作")
            result = engine.estimate(
                Path(str(request.get("input") or "")),
                Path(str(request.get("output") or "")),
                int(request.get("bit_depth") or 8),
            )
            write_response({"id": request_id, "ok": True, **result})
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc(file=sys.stderr)
            write_response({"id": request_id, "ok": False, "error": str(exc) or exc.__class__.__name__})
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--component-root", type=Path, default=Path.cwd())
    parser.add_argument("--stdio", action="store_true")
    parser.add_argument("--smoke-test", action="store_true")
    args = parser.parse_args()
    engine = PersonDepthEngine(args.component_root)
    if args.smoke_test:
        engine.smoke()
        return 0
    if args.stdio:
        return run_stdio(engine)
    parser.error("必须指定 --stdio 或 --smoke-test")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
