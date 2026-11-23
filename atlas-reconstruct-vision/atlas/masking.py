from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

_REMBG_SESSION = None


def _softmax(values: np.ndarray, axis: int = 1) -> np.ndarray:
    shifted = values - np.max(values, axis=axis, keepdims=True)
    exp = np.exp(shifted)
    return exp / np.sum(exp, axis=axis, keepdims=True)


def infer_person_mask(
    image: Image.Image,
    model_path: str | Path,
    threshold: float = 0.45,
) -> Image.Image:
    """对单人素材推理人物前景，输出与原图同尺寸的灰度 Mask。"""
    source = image.convert("RGB")
    resized = source.resize((192, 192), Image.Resampling.BILINEAR)
    array = np.asarray(resized, dtype=np.float32) / 255.0
    array = (array - 0.5) / 0.5
    tensor = np.transpose(array, (2, 0, 1))[None, ...]
    session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    logits = session.run(None, {session.get_inputs()[0].name: tensor})[0]
    probs = _softmax(logits, axis=1)[0, 1]
    mask = (probs >= threshold).astype(np.uint8) * 255
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    mask = cv2.resize(mask, source.size, interpolation=cv2.INTER_LINEAR)
    return Image.fromarray(mask, mode="L")


def segment_person_crop(
    image_path: str | Path,
    bbox: tuple[int, int, int, int],
    model_path: str | Path,
    output_path: str | Path,
    threshold: float = 0.45,
) -> Path:
    """使用本机 PPHumanSeg ONNX 模型生成全画布人物 Mask。"""
    source = Image.open(image_path).convert("RGB")
    x, y, width, height = bbox
    crop = source.crop((x, y, x + width, y + height))
    coarse = np.asarray(infer_person_mask(crop, model_path, threshold), dtype=np.uint8)
    from rembg import new_session, remove
    global _REMBG_SESSION
    if _REMBG_SESSION is None:
        _REMBG_SESSION = new_session("u2net_human_seg")
    fine = np.asarray(remove(crop, session=_REMBG_SESSION).getchannel("A"))
    # 合并轮廓以覆盖包袋及鞋尖，人物原始清除不使用软 Alpha 留下残影。
    mask = np.maximum(coarse, (fine > 16).astype(np.uint8) * 255)

    canvas = np.zeros((source.height, source.width), dtype=np.uint8)
    canvas[y : y + height, x : x + width] = mask
    target = Path(output_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(canvas, mode="L").save(target)
    return target


def create_person_cutout(
    image_path: str | Path,
    model_path: str | Path,
    output_path: str | Path,
    threshold: float = 0.45,
    leg_gap_cleanup: bool = False,
) -> Path:
    source = Image.open(image_path).convert("RGBA")
    try:
        global _REMBG_SESSION
        from rembg import new_session, remove

        if _REMBG_SESSION is None:
            _REMBG_SESSION = new_session("u2net_human_seg")
        source = remove(
            source,
            session=_REMBG_SESSION,
            alpha_matting=True,
            alpha_matting_foreground_threshold=240,
            alpha_matting_background_threshold=10,
            alpha_matting_erode_size=8,
        ).convert("RGBA")
        mask = source.getchannel("A")
    except (ImportError, RuntimeError):
        mask = infer_person_mask(source, model_path, threshold)
        source.putalpha(mask)
    alpha = np.asarray(mask)
    ys, xs = np.nonzero(alpha > 16)
    if not len(xs):
        raise ValueError("未在生成素材中识别到人物")
    margin = max(4, round(min(source.size) * 0.004))
    box = (
        max(0, int(xs.min()) - margin),
        max(0, int(ys.min()) - margin),
        min(source.width, int(xs.max()) + margin + 1),
        min(source.height, int(ys.max()) + margin + 1),
    )
    cutout = source.crop(box)
    if leg_gap_cleanup:
        # 仅清理与画面下缘相连的浅色背景，不以固定多边形切除衣物。
        rgb = np.asarray(cutout.convert("RGB"))
        hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
        candidate = ((hsv[:, :, 1] < 32) & (hsv[:, :, 2] > 205)).astype(np.uint8)
        candidate[:round(cutout.height * 0.48)] = 0
        count, labels = cv2.connectedComponents(candidate)
        bottom_labels = np.unique(labels[-1])
        cleanup = np.isin(labels, bottom_labels[bottom_labels != 0])
        alpha = np.asarray(cutout.getchannel("A")).copy()
        alpha[cleanup] = 0
        cutout.putalpha(Image.fromarray(alpha))
    target = Path(output_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    cutout.save(target, format="PNG", optimize=False, compress_level=9)
    return target


def prepare_mask(mask: Image.Image, grow_px: int, feather_px: float) -> Image.Image:
    array = np.asarray(mask.convert("L"), dtype=np.uint8)
    if grow_px:
        size = abs(grow_px) * 2 + 1
        kernel = np.ones((size, size), np.uint8)
        operation = cv2.dilate if grow_px > 0 else cv2.erode
        array = operation(array, kernel, iterations=1)
    if feather_px > 0:
        sigma = max(0.1, feather_px)
        array = cv2.GaussianBlur(array, (0, 0), sigmaX=sigma, sigmaY=sigma)
    return Image.fromarray(array, mode="L")
