"""Case-only diagnostic: transfer reference weave to the generated brown trousers."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / '本地资料/产出/分析报告/一键复刻裤装面料-20260917'


def source_detail(patch: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY).astype(np.float32)
    detail = gray - cv2.GaussianBlur(gray, (0, 0), 4)
    return detail - detail.mean()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--scale', type=float, default=0.75)
    parser.add_argument('--gain', type=float, default=0.5)
    parser.add_argument('--name', default='case-transfer-075')
    args = parser.parse_args()
    out = BASE / args.name
    out.mkdir(parents=True, exist_ok=True)
    with Image.open(BASE / 'short-crop-4k/result.png') as image:
        base = np.asarray(image.convert('RGB')).copy()
    with Image.open(BASE / '织纹局部.png') as image:
        source = np.asarray(image.convert('RGB'))[40:690, 310:690]
    source = cv2.resize(source, None, fx=args.scale, fy=args.scale, interpolation=cv2.INTER_AREA)
    texture = source_detail(source)
    height, width = base.shape[:2]
    repeat_y = (height + texture.shape[0] - 1) // texture.shape[0]
    repeat_x = (width + texture.shape[1] - 1) // texture.shape[1]
    tiled = np.tile(texture, (repeat_y, repeat_x))[:height, :width]
    shifted = np.roll(tiled, (texture.shape[0] // 2, texture.shape[1] // 2), axis=(0, 1))
    yy = np.arange(height) % texture.shape[0]
    xx = np.arange(width) % texture.shape[1]
    distance_y = np.minimum(yy, texture.shape[0] - yy)
    distance_x = np.minimum(xx, texture.shape[1] - xx)
    weight = np.minimum(distance_y[:, None], distance_x[None, :]).astype(np.float32)
    weight = np.clip(weight / 24, 0, 1)
    detail = tiled * weight + shifted * (1 - weight)

    hsv = cv2.cvtColor(base, cv2.COLOR_RGB2HSV)
    region = np.zeros((height, width), np.uint8)
    outline = np.array([
        (1360, 870), (2300, 870), (2480, 1600), (2470, 2800),
        (2360, 4540), (1870, 4540), (1810, 2700), (1720, 2350),
        (1500, 4540), (940, 4540), (990, 3000), (1210, 1800),
    ], dtype=np.int32)
    cv2.fillPoly(region, [outline], 255)
    color = cv2.bitwise_or(
        cv2.inRange(hsv, (0, 48, 27), (15, 255, 140)),
        cv2.inRange(hsv, (170, 48, 27), (179, 255, 140)),
    )
    mask = cv2.bitwise_and(region, color)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(mask)
    cv2.drawContours(filled, [c for c in contours if cv2.contourArea(c) > 5000], -1, 255, -1)
    mask = cv2.bitwise_and(filled, region)
    mask[hsv[:, :, 2] > 160] = 0
    hem_points = ((1200, 4450), (2100, 4450))
    shoe_points = ((1200, 4600), (2100, 4600))
    if not all(mask[y, x] == 255 for x, y in hem_points):
        raise RuntimeError('trouser_hem_not_fully_covered')
    if any(mask[y, x] != 0 for x, y in shoe_points):
        raise RuntimeError('shoe_region_in_texture_mask')
    alpha = cv2.GaussianBlur(mask.astype(np.float32) / 255, (0, 0), 1.5)
    alpha[mask == 0] = 0

    weave = np.clip(detail * args.gain, -12, 12)
    result = np.clip(base.astype(np.float32) + weave[:, :, None] * alpha[:, :, None], 0, 255).astype(np.uint8)
    Image.fromarray(result).save(out / 'result.png')
    Image.fromarray(mask).save(out / 'mask.png')
    outside_changed = int(np.count_nonzero(np.any(result[mask == 0] != base[mask == 0], axis=1)))
    (out / 'report.json').write_text(json.dumps({
        'method': 'case-only source-weave high-frequency transfer',
        'source': str(BASE / '织纹局部.png'),
        'base': str(BASE / 'short-crop-4k/result.png'),
        'scale': args.scale,
        'gain': args.gain,
        'texture_std': round(float(texture.std()), 3),
        'masked_pixels': int(np.count_nonzero(mask)),
        'hem_points_covered': True,
        'shoe_points_excluded': True,
        'outside_changed_pixels': outside_changed,
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    print((out / 'report.json').read_text(encoding='utf-8'))


if __name__ == '__main__':
    main()
