"""对全尺寸真实一键复刻样张运行自动追色并保存独立结果。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from canvas_core.color_fidelity import (
    crop_rgb,
    feathered_mask_blend,
    feathered_roi_blend,
    inspect_color_fidelity,
    masked_fit_samples,
    seeded_fabric_mask,
    smart_color_match_auto,
    smart_color_match_preview,
)


def parse_roi(value: str) -> tuple[int, int, int, int]:
    values = tuple(int(part.strip()) for part in value.split(","))
    if len(values) != 4:
        raise argparse.ArgumentTypeError("ROI 格式应为 x,y,width,height")
    return values


def load(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        return np.asarray(image.convert("RGB"))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--generated", type=Path, required=True)
    parser.add_argument("--reference-roi", type=parse_roi, required=True)
    parser.add_argument("--reference-apply-roi", type=parse_roi)
    parser.add_argument("--generated-roi", type=parse_roi, required=True)
    parser.add_argument("--apply-roi", type=parse_roi)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--feather", type=int, default=16)
    args = parser.parse_args()
    reference, generated = load(args.reference), load(args.generated)
    reference_crop = crop_rgb(reference, args.reference_roi)
    generated_crop = crop_rgb(generated, args.generated_roi)
    if args.reference_apply_roi and args.apply_roi:
        reference_mask = seeded_fabric_mask(reference, args.reference_roi, args.reference_apply_roi)
        mask = seeded_fabric_mask(generated, args.generated_roi, args.apply_roi)
        reference_fit = masked_fit_samples(reference, reference_mask)
        generated_fit = masked_fit_samples(generated, mask)
        fitted, selected = smart_color_match_auto(reference_fit, generated_fit)
        target_pixels = generated[mask > 0].reshape(1, -1, 3)
        fitted_pixels = smart_color_match_preview(
            reference_fit, generated_fit, selected["strength"], selected["strategy"], target_pixels
        ).reshape(-1, 3)
        fitted_full = generated.copy()
        fitted_full[mask > 0] = fitted_pixels
        output = feathered_mask_blend(generated, fitted_full, mask, args.feather)
        mask_pixels = int(mask.sum())
    elif args.apply_roi:
        fitted, selected = smart_color_match_auto(reference_crop, generated_crop)
        fitted_full = smart_color_match_preview(
            reference_crop, generated_crop, selected["strength"], selected["strategy"], generated
        )
        mask = seeded_fabric_mask(generated, args.generated_roi, args.apply_roi)
        output = feathered_mask_blend(generated, fitted_full, mask, args.feather)
        mask_pixels = int(mask.sum())
    else:
        fitted, selected = smart_color_match_auto(reference_crop, generated_crop)
        output = feathered_roi_blend(generated, fitted, args.generated_roi, args.feather)
        mask_pixels = int(args.generated_roi[2] * args.generated_roi[3])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(output).save(args.output, "PNG")
    args.report.write_text(json.dumps({
        "reference_roi": args.reference_roi,
        "reference_apply_roi": args.reference_apply_roi,
        "generated_roi": args.generated_roi,
        "apply_roi": args.apply_roi,
        "mask_pixels": mask_pixels,
        "feather": args.feather,
        "selected": selected,
        "before": inspect_color_fidelity(reference_crop, generated_crop).as_dict(),
        "after": inspect_color_fidelity(reference_crop, fitted).as_dict(),
        "output": str(args.output),
    }, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
