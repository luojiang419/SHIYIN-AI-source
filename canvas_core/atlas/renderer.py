from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import cv2
from PIL import Image

from .masking import prepare_mask
from .scene import load_scene


@dataclass(frozen=True)
class RenderMetrics:
    output_sha256: str
    changed_pixels: int
    changed_inside_mask: int
    changed_outside_mask: int
    active_mask_pixels: int
    inside_change_ratio: float
    deterministic: bool = True


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _pixel_metrics(base: Image.Image, output: Image.Image, mask: Image.Image) -> tuple[int, int, int, int, float]:
    base_rgb = np.asarray(base.convert("RGB"), dtype=np.int16)
    output_rgb = np.asarray(output.convert("RGB"), dtype=np.int16)
    changed = np.any(base_rgb != output_rgb, axis=2)
    active = np.asarray(mask.convert("L")) > 0
    changed_inside = int(np.count_nonzero(changed & active))
    changed_outside = int(np.count_nonzero(changed & ~active))
    active_pixels = int(np.count_nonzero(active))
    ratio = changed_inside / active_pixels if active_pixels else 0.0
    return int(np.count_nonzero(changed)), changed_inside, changed_outside, active_pixels, ratio


def render_candidate_frame(
    scene_path: str | Path,
    slot_id: str,
    candidate_path: str | Path,
    output_path: str | Path,
    *,
    feather_px: float | None = None,
    grow_px: int | None = None,
) -> tuple[Path, Path, RenderMetrics]:
    loaded = load_scene(scene_path)
    scene = loaded.scene
    slot = scene.slot(slot_id)
    if not slot.mask_path:
        raise ValueError(f"槽位 {slot_id} 未配置 Mask")

    base = Image.open(loaded.resolve(scene.base_image)).convert("RGB")
    candidate = Image.open(candidate_path).convert("RGB")
    expected = (scene.canvas.width, scene.canvas.height)
    if base.size != expected:
        raise ValueError(f"模板尺寸 {base.size} 与 Scene Graph {expected} 不一致")
    if candidate.size != expected:
        raise ValueError(f"候选帧必须为 {expected[0]}×{expected[1]}，实际为 {candidate.size[0]}×{candidate.size[1]}")

    raw_mask = Image.open(loaded.resolve(slot.mask_path)).convert("L")
    mask = prepare_mask(
        raw_mask,
        slot.grow_px if grow_px is None else grow_px,
        slot.feather_px if feather_px is None else feather_px,
    )
    output = Image.composite(candidate, base, mask)

    target = Path(output_path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    output.save(target, format="PNG", optimize=False, compress_level=9)
    changed, inside, outside, active, ratio = _pixel_metrics(base, output, mask)
    metrics = RenderMetrics(
        output_sha256=_sha256(target),
        changed_pixels=changed,
        changed_inside_mask=inside,
        changed_outside_mask=outside,
        active_mask_pixels=active,
        inside_change_ratio=round(ratio, 6),
    )
    support_path = target.with_suffix(".mask.png")
    mask.save(support_path)
    manifest_path = target.with_suffix(".manifest.json")
    manifest = {
        "engine": "atlas-precision-replace/0.1.0",
        "template_id": scene.template_id,
        "template_version": scene.version,
        "slot_id": slot_id,
        "mode": "candidate_frame",
        "candidate": str(Path(candidate_path).resolve()),
        "output": str(target),
        "support_mask": str(support_path),
        "base_sha256": _sha256(loaded.resolve(scene.base_image)),
        "mask": str(loaded.resolve(slot.mask_path)),
        "parameters": {
            "grow_px": slot.grow_px if grow_px is None else grow_px,
            "feather_px": slot.feather_px if feather_px is None else feather_px,
        },
        "qa": asdict(metrics),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return target, manifest_path, metrics


def _fit_cutout_to_slot(
    cutout: Image.Image,
    bbox: tuple[int, int, int, int],
    canvas_size: tuple[int, int],
    anchor: str = "feet",
) -> tuple[Image.Image, Image.Image]:
    x, y, width, height = bbox
    rgba = cutout.convert("RGBA")
    alpha = np.asarray(rgba.getchannel("A"))
    ys, xs = np.nonzero(alpha > 16)
    if not len(xs):
        raise ValueError("透明素材没有有效人物 Alpha")
    cropped = rgba.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    scale = min(width / cropped.width, height / cropped.height)
    target_size = (max(1, round(cropped.width * scale)), max(1, round(cropped.height * scale)))
    resized = cropped.resize(target_size, Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", canvas_size, (0, 0, 0, 0))
    left = round(x + width / 2 - target_size[0] / 2)
    top = y + height - target_size[1] if anchor == "feet" else round(y + (height - target_size[1]) / 2)
    if anchor == "top_left":
        left, top = x, y
    elif anchor == "waist":
        top = round(y + height * 0.45 - target_size[1] * 0.45)
    canvas.alpha_composite(resized, (left, top))
    return canvas, canvas.getchannel("A")


def render_cutout_asset(
    scene_path: str | Path,
    slot_id: str,
    cutout_path: str | Path,
    output_path: str | Path,
    *,
    inpaint_radius: float = 5.0,
    background_method: str = "paper_texture",
) -> tuple[Path, Path, RenderMetrics]:
    """清除原槽位人物后，按脚底锚点放入透明人物素材。"""
    loaded = load_scene(scene_path)
    scene = loaded.scene
    slot = scene.slot(slot_id)
    if not slot.mask_path:
        raise ValueError(f"槽位 {slot_id} 未配置 Mask")
    expected = (scene.canvas.width, scene.canvas.height)
    base = Image.open(loaded.resolve(scene.base_image)).convert("RGB")
    if base.size != expected:
        raise ValueError(f"模板尺寸 {base.size} 与 Scene Graph {expected} 不一致")

    raw_mask = Image.open(loaded.resolve(slot.mask_path)).convert("L")
    if slot.repair_mask_path:
        repair = Image.open(loaded.resolve(slot.repair_mask_path)).convert("L")
        raw_mask = Image.fromarray(np.maximum(np.asarray(raw_mask), np.asarray(repair)))
    erase_mask = prepare_mask(raw_mask, slot.grow_px + 2, max(slot.feather_px, 1.5))
    base_rgb = np.asarray(base).copy()
    binary = (np.asarray(raw_mask) > 32).astype(np.uint8) * 255
    if background_method == "telea":
        base_bgr = base_rgb[:, :, ::-1].copy()
        expanded = cv2.dilate(binary, np.ones((9, 9), np.uint8), iterations=1)
        inpainted_bgr = cv2.inpaint(base_bgr, expanded, inpaint_radius, cv2.INPAINT_TELEA)
        inpainted = Image.fromarray(inpainted_bgr[:, :, ::-1], mode="RGB")
    elif background_method == "paper_texture":
        hsv = cv2.cvtColor(base_rgb, cv2.COLOR_RGB2HSV)
        excluded = cv2.dilate(binary, np.ones((21, 21), np.uint8)) > 0
        for other in scene.slots:
            if other.slot_id != slot_id:
                ox, oy, ow, oh = other.bbox
                excluded[oy:oy + oh, ox:ox + ow] = True
        paper = (~excluded) & (hsv[:, :, 1] < 60) & (hsv[:, :, 2] > 155)
        weights = cv2.GaussianBlur(paper.astype(np.float32), (0, 0), 45)
        samples = base_rgb[paper]
        fallback = np.median(samples, axis=0) if len(samples) else np.array([229, 220, 201])
        colors = cv2.GaussianBlur(base_rgb.astype(np.float32) * paper[:, :, None], (0, 0), 45)
        local = np.where(weights[:, :, None] > 0.001, colors / np.maximum(weights[:, :, None], 0.001), fallback)
        rng = np.random.default_rng(20260922)
        noise = rng.normal(0, 4, (base.height, base.width)).astype(np.float32)
        texture_noise = cv2.GaussianBlur(noise, (0, 0), 0.6) + cv2.GaussianBlur(noise, (0, 0), 3) * 2
        texture = np.clip(local + texture_noise[:, :, None], 0, 255).astype(np.uint8)
        inpainted = Image.fromarray(texture, mode="RGB")
    else:
        raise ValueError("background_method 只支持 paper_texture 或 telea")
    plate = Image.composite(inpainted, base, erase_mask)

    cutout = Image.open(cutout_path).convert("RGBA")
    fitted, fitted_alpha = _fit_cutout_to_slot(cutout, slot.bbox, expected, slot.anchor.value)
    shadow = np.zeros((base.height, base.width), dtype=np.uint8)
    fy, fx = np.nonzero(np.asarray(fitted_alpha) > 32)
    if len(fx):
        floor = int(fy.max())
        feet = fx[fy >= floor - 10]
        cv2.ellipse(shadow, (int(np.mean(feet)), floor), (max(4, int(np.ptp(feet) / 2)), 3), 0, 0, 360, 55, -1)
        shadow = cv2.GaussianBlur(shadow, (0, 0), 3)
        shadow = np.minimum(shadow, np.asarray(erase_mask))
    shadow_layer = Image.new("RGBA", expected, (70, 57, 45, 0))
    shadow_layer.putalpha(Image.fromarray(shadow))
    plate = Image.alpha_composite(plate.convert("RGBA"), shadow_layer)
    output = Image.alpha_composite(plate, fitted).convert("RGB")

    target = Path(output_path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    output.save(target, format="PNG", optimize=False, compress_level=9)
    allowed_array = np.maximum(np.asarray(erase_mask), np.asarray(fitted_alpha))
    allowed_mask = Image.fromarray(allowed_array.astype(np.uint8), mode="L")
    changed, inside, outside, active, ratio = _pixel_metrics(base, output, allowed_mask)
    metrics = RenderMetrics(
        output_sha256=_sha256(target),
        changed_pixels=changed,
        changed_inside_mask=inside,
        changed_outside_mask=outside,
        active_mask_pixels=active,
        inside_change_ratio=round(ratio, 6),
    )
    support_path = target.with_suffix(".mask.png")
    allowed_mask.save(support_path)
    manifest_path = target.with_suffix(".manifest.json")
    manifest = {
        "engine": "atlas-precision-replace/0.1.0",
        "template_id": scene.template_id,
        "template_version": scene.version,
        "slot_id": slot_id,
        "mode": "cutout_asset",
        "cutout": str(Path(cutout_path).resolve()),
        "output": str(target),
        "support_mask": str(support_path),
        "base_sha256": _sha256(loaded.resolve(scene.base_image)),
        "mask": str(loaded.resolve(slot.mask_path)),
        "parameters": {"inpaint_radius": inpaint_radius, "background_method": background_method, "anchor": slot.anchor.value},
        "qa": asdict(metrics),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return target, manifest_path, metrics


def render_box_asset(
    scene_path: str | Path,
    slot_id: str,
    asset_path: str | Path,
    output_path: str | Path,
    *,
    fit: str | None = None,
) -> tuple[Path, Path, RenderMetrics]:
    """把场景/商品/面料素材确定性缩放到矩形槽位。"""
    loaded = load_scene(scene_path)
    scene = loaded.scene
    slot = scene.slot(slot_id)
    if not slot.mask_path:
        raise ValueError(f"槽位 {slot_id} 未配置 Mask")
    base = Image.open(loaded.resolve(scene.base_image)).convert("RGB")
    fit = fit or slot.fit
    if fit not in {"cover", "contain"}:
        raise ValueError("fit 只支持 cover 或 contain")
    asset = Image.open(asset_path).convert("RGB")
    x, y, width, height = slot.bbox
    scale = max(width / asset.width, height / asset.height) if fit == "cover" else min(width / asset.width, height / asset.height)
    resized = asset.resize((max(1, round(asset.width * scale)), max(1, round(asset.height * scale))), Image.Resampling.LANCZOS)
    tile = Image.new("RGB", (width, height), "white")
    left = round((width - resized.width) / 2)
    top = round((height - resized.height) / 2)
    if slot.anchor.value == "feet":
        top = height - resized.height
    elif slot.anchor.value == "top_left":
        left, top = 0, 0
    elif slot.anchor.value == "waist":
        top = round((height - resized.height) * 0.45)
    tile.paste(resized, (left, top))
    candidate = base.copy()
    candidate.paste(tile, (x, y))
    raw_mask = Image.open(loaded.resolve(slot.mask_path)).convert("L")
    mask = prepare_mask(raw_mask, 0, slot.feather_px)
    output = Image.composite(candidate, base, mask)
    target = Path(output_path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    output.save(target, format="PNG", optimize=False, compress_level=9)
    changed, inside, outside, active, ratio = _pixel_metrics(base, output, mask)
    metrics = RenderMetrics(_sha256(target), changed, inside, outside, active, round(ratio, 6))
    support_path = target.with_suffix(".mask.png")
    mask.save(support_path)
    manifest_path = target.with_suffix(".manifest.json")
    manifest = {
        "engine": "atlas-precision-replace/0.1.0",
        "template_id": scene.template_id,
        "template_version": scene.version,
        "slot_id": slot_id,
        "mode": "box_asset",
        "asset": str(Path(asset_path).resolve()),
        "output": str(target),
        "support_mask": str(support_path),
        "base_sha256": _sha256(loaded.resolve(scene.base_image)),
        "mask": str(loaded.resolve(slot.mask_path)),
        "parameters": {"fit": fit, "bbox": list(slot.bbox)},
        "qa": asdict(metrics),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return target, manifest_path, metrics
