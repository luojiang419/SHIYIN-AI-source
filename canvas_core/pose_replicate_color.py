"""蓝色牛仔服装的受限追色；只处理可靠布面，保留生成原图并报告实际复验。"""
from __future__ import annotations

from pathlib import Path
import re

import cv2
import numpy as np
from PIL import Image

from canvas_core.color_fidelity import delta_e_ciede2000, palette_overlap
from canvas_core.fabric_enhancement import denim_material_patch, read_rgb


def requests_recolor(text: str) -> bool:
    for clause in re.split(r"[，,。；;\n]", str(text or "")):
        if re.search(r"(?:不要|不得|不能|不改变|不改|保持|保留)", clause):
            continue
        if re.search(r"(?:改色|染成|(?:颜色|配色|色彩).{0,6}(?:改成|改为|换成)|(?:改成|改为|换成).{0,10}(?:色|配色))", clause):
            return True
    return False


def _denim_mask(rgb):
    if denim_material_patch(rgb) is None:
        return None
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    candidate = ((hsv[..., 0] >= 95) & (hsv[..., 0] <= 130) & (hsv[..., 1] >= 40)
                 & (hsv[..., 2] >= 30) & (hsv[..., 2] <= 245)).astype("uint8")
    closed = cv2.morphologyEx(candidate, cv2.MORPH_CLOSE, np.ones((5, 5), "uint8"))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(closed)
    if count < 2:
        return None
    areas = stats[1:, cv2.CC_STAT_AREA]; selected = int(np.argmax(areas)) + 1
    area = int(areas[selected - 1])
    if not .08 <= area / candidate.size <= .88 or area < areas.sum() * .80:
        return None
    # 只改原图确认为蓝色的像素，不把孔洞中的皮肤、五金或缝线一起染色。
    mask = ((labels == selected) & (candidate > 0)).astype("uint8")
    return cv2.erode(mask, np.ones((3, 3), "uint8"))


def _lab(rgb):
    return cv2.cvtColor(rgb.astype("float32") / 255.0, cv2.COLOR_RGB2LAB)


def _metrics(reference_lab, generated_lab):
    left = np.median(reference_lab, axis=0); right = np.median(generated_lab, axis=0)
    return {"median_delta_e00": round(float(delta_e_ciede2000(left, right)), 3),
            "lightness_offset": round(float(right[0] - left[0]), 3),
            "palette_overlap": round(palette_overlap(reference_lab, generated_lab), 3)}


def _region_samples(lab, mask):
    _, xs = np.nonzero(mask)
    left, right = int(xs.min()), int(xs.max())
    columns = np.arange(mask.shape[1])[None, :]
    return [lab[(mask > 0) & (columns >= left + (right - left) * low)
                & (columns < left + (right - left) * high)]
            for low, high in ((.05, .35), (.35, .65), (.65, .95))]


def match_reference_denim_color(generated, reference, output, control=None):
    source = read_rgb(reference); base = read_rgb(generated)
    reference_mask = _denim_mask(source); mask = _denim_mask(base)
    if reference_mask is None or mask is None:
        return {"status": "skipped", "reason": "reliable_single_denim_region_unavailable"}
    if control:
        with Image.open(control) as image:
            depth = np.asarray(image.convert("L").resize((base.shape[1], base.shape[0]), Image.Resampling.NEAREST))
        supported = mask & (depth > 4)
        if supported.sum() < mask.sum() * .90:
            return {"status": "skipped", "reason": "control_foreground_mismatch"}
        mask = supported
    reference_lab = _lab(source); base_lab = _lab(base)
    # 排除边界及最强明暗边缘，使用多处布面统计，不对整张人物照片求平均色。
    ref_samples = reference_lab[reference_mask > 0]; samples = base_lab[mask > 0]
    if min(len(ref_samples), len(samples)) < 4096:
        return {"status": "skipped", "reason": "too_few_fabric_pixels"}
    before = _metrics(ref_samples, samples)
    med_ref = np.median(ref_samples, axis=0); med_base = np.median(samples, axis=0)
    shifts = med_ref - med_base
    if abs(shifts[0]) > 18 or np.linalg.norm(shifts[1:]) > 25:
        return {"status": "skipped", "reason": "color_difference_exceeds_guard", "before": before}
    low = cv2.GaussianBlur(base_lab, (0, 0), 2)
    corrected_low = low.copy()
    for channel in range(3):
        ref_iqr = np.percentile(ref_samples[:, channel], 80) - np.percentile(ref_samples[:, channel], 20)
        base_iqr = np.percentile(samples[:, channel], 80) - np.percentile(samples[:, channel], 20)
        scale = float(np.clip(ref_iqr / max(float(base_iqr), 1), .75, 1.25))
        corrected_low[..., channel] = (low[..., channel] - med_base[channel]) * scale + med_ref[channel]
    corrected = corrected_low + (base_lab - low)
    ref_regions = _region_samples(reference_lab, reference_mask)
    current_regions = _region_samples(corrected, mask)
    # 只作缓慢变化的小幅空间修正，避免全局中位数掩盖一侧衣片仍明显偏色。
    _, xs = np.nonzero(mask); left, right = int(xs.min()), int(xs.max())
    columns = (np.arange(mask.shape[1]) - left) / max(1, right - left)
    for channel, limit in ((0, 4), (1, 2), (2, 2)):
        deltas = [float(np.clip(np.median(r[:, channel]) - np.median(g[:, channel]), -limit, limit))
                  for r, g in zip(ref_regions, current_regions)]
        corrected[..., channel] += np.interp(columns, (.2, .5, .8), deltas)[None, :]
    corrected[..., 0] = np.clip(corrected[..., 0], 0, 100)
    rgb = np.rint(np.clip(cv2.cvtColor(corrected, cv2.COLOR_LAB2RGB), 0, 1) * 255).astype("uint8")
    alpha = cv2.GaussianBlur(mask.astype("float32"), (0, 0), 2) * mask
    result = np.rint(base * (1 - alpha[..., None]) + rgb * alpha[..., None]).astype("uint8")
    # 未识别为服装的区域必须逐像素保留，且不覆盖原始返回。
    assert np.array_equal(base[mask == 0], result[mask == 0])
    after_lab = _lab(result); after = _metrics(ref_samples, after_lab[mask > 0])
    regions = [_metrics(r, g) for r, g in zip(ref_regions, _region_samples(after_lab, mask))]
    passed = all(item["median_delta_e00"] <= 3 and abs(item["lightness_offset"]) <= 3.5
                 and item["palette_overlap"] >= .62 for item in [after, *regions])
    audit = {"status": "applied" if passed else "rejected", "color_distribution_passed": passed,
             "method": "guarded_denim_lab_low_frequency_v1", "reference_pixels": int(reference_mask.sum()),
             "garment_pixels": int(mask.sum()), "outside_garment_unchanged": True, "before": before, "after": after,
             "three_region_checks": regions,
             "limitations": "布面颜色分布复验，不代表纹样结构或所有像素完全一致；不适用于无法可靠定位的服装。"}
    if passed:
        destination = Path(output)
        if destination.resolve() in {Path(generated).resolve(), Path(reference).resolve()}:
            raise ValueError("不能覆盖原图")
        Image.fromarray(result).save(destination, format="PNG")
    return audit
