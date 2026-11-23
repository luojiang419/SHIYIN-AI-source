"""对同一参考/候选 ROI 比较保守色彩追色策略，不修改输入文件。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from canvas_core.color_fidelity import (
    calibrate_lightness_preview,
    inspect_color_fidelity,
    rgb_to_lab,
    smart_color_match_preview,
)


def load_rgb(path: Path) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"无法读取图片：{path}")
    return cv2.cvtColor(image, cv2.COLOR_BGR2RGB)


def mean_only_match(reference: np.ndarray, generated: np.ndarray, strength: float) -> np.ndarray:
    reference_lab, source_lab = rgb_to_lab(reference), rgb_to_lab(generated)
    offset = reference_lab.reshape(-1, 3).mean(0) - source_lab.reshape(-1, 3).mean(0)
    adjusted = source_lab + offset * strength
    encoded = adjusted.copy()
    encoded[..., 0] *= 255.0 / 100.0
    encoded[..., 1:] += 128.0
    return cv2.cvtColor(np.clip(encoded, 0, 255).astype(np.uint8), cv2.COLOR_LAB2RGB)


def report(image: np.ndarray, reference: np.ndarray) -> dict:
    return inspect_color_fidelity(reference, image).as_dict()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--generated", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    reference, generated = load_rgb(args.reference), load_rgb(args.generated)
    if reference.shape != generated.shape:
        raise ValueError("参考与候选 ROI 必须具有相同像素尺寸")
    variants = {
        "原始候选": generated,
        "仅亮度中位数校正": calibrate_lightness_preview(reference, generated),
        "Lab 均值迁移 82%": mean_only_match(reference, generated, .82),
        "Lab 均值方差迁移 82%": smart_color_match_preview(reference, generated, .82),
        "Lab 均值方差迁移 100%": smart_color_match_preview(reference, generated, 1),
    }
    payload = {
        "method": "固定真实 ROI 的后处理消融；DeltaE00 使用位置对齐像素，色板覆盖度比较 Lab 分布。",
        "reference": str(args.reference),
        "generated": str(args.generated),
        "results": {name: report(image, reference) for name, image in variants.items()},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
