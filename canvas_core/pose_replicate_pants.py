"""深度复刻的通用裤装定位与裁片映射。"""

import hashlib
import os
import sys
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

MODEL_SHA = "02e6f1545475bc549184b6710487555b4b73eb08354cc3a480fb4fab1473a9d3"


@lru_cache(maxsize=1)
def _parser():
    import onnxruntime as ort

    root = (
        Path(sys.executable).resolve().parents[3]
        if getattr(sys, "frozen", False)
        else Path(__file__).resolve().parents[1]
    )
    path = Path(
        os.environ.get(
            "SHIYIN_PANTS_MODEL", root / "data/system/models/clothing/segformer-b0.onnx"
        )
    )
    if not path.is_file() or path.stat().st_size != 15199746:
        raise FileNotFoundError("pants_model_unavailable")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != MODEL_SHA:
        raise ValueError("pants_model_checksum")
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    return ort.InferenceSession(data, opts, providers=["CPUExecutionProvider"])


def _largest(mask):
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
    if count < 2:
        return np.zeros_like(mask)
    return (labels == 1 + stats[1:, 4].argmax()).astype(np.uint8)


def _segment(rgb, *, generated=False, pose=False):
    # 下半身近景向上补出上下文，降低短裤被误判为上装的概率。
    sess = _parser()
    inp = np.asarray(Image.fromarray(rgb).resize((260, 370)), np.float32) / 255
    inp = np.pad(inp, ((125, 17), (126, 126), (0, 0)), mode="edge")
    inp = (
        ((inp - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225])
        .transpose(2, 0, 1)[None]
        .astype(np.float32)
    )
    raw = sess.run(None, {sess.get_inputs()[0].name: inp})[0][0]
    classes = raw[:, 32:123, 32:96].argmax(0)
    if pose and (classes == 6).mean() < 0.065:
        return None
    labels = [5, 6, 7] if generated else [5, 6]
    score = np.max(raw[labels], axis=0) - np.max(np.delete(raw, labels, axis=0), axis=0)
    score = cv2.resize(score, (512, 512), interpolation=cv2.INTER_CUBIC)[
        125:495, 126:386
    ]
    scale = min(1, 760 / max(rgb.shape[:2]))
    work = cv2.resize(rgb, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    score = cv2.resize(score, work.shape[1::-1], interpolation=cv2.INTER_LINEAR)
    seed = _largest((score > 0).astype(np.uint8))
    if not 0.055 < seed.mean() < 0.74:
        return None
    k = max(5, round(len(seed) * 0.024))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1))
    gc = np.where(seed, cv2.GC_PR_FGD, cv2.GC_PR_BGD).astype(np.uint8)
    gc[cv2.dilate(seed, kernel) == 0] = 0
    gc[(cv2.erode(seed, kernel) > 0) & (score > 1)] = 1
    if not (gc == 1).any() or not (gc == 0).any():
        return None
    cv2.grabCut(work, gc, None, None, None, 3, cv2.GC_INIT_WITH_MASK)
    seg = _largest(gc & 1)
    # 排除袖口、鞋袜和裤脚下方连续的肤色区域。
    bg = cv2.resize(
        cv2.resize(
            np.max(raw[[9, 10, 12, 13, 14, 15, 16, 17]], axis=0)
            - np.max(raw[labels], axis=0),
            (512, 512),
        )[125:495, 126:386],
        work.shape[1::-1],
    )
    seg[(bg > 1.5) & (score < -1.5)] = 0
    seg = _largest(seg)
    contours = cv2.findContours(seg, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    cv2.drawContours(seg, contours, -1, 1, -1)
    seg = cv2.morphologyEx(seg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    seg = _refine(work, seg)
    return cv2.resize(seg * 255, rgb.shape[1::-1], interpolation=cv2.INTER_LINEAR)


def _refine(img, seg):
    # 对主色集中的面料，以裤片内部色度分布纠正近邻的漏选和粘连。
    x, y, w, h = cv2.boundingRect(seg)
    if w < 40 or h < 40:
        return seg
    color = cv2.cvtColor(img, cv2.COLOR_RGB2LAB).astype(np.float32)
    core = cv2.erode(seg, np.ones((11, 11), np.uint8)) > 0
    if core.sum() < 500:
        return seg
    values = color[core]
    med = np.median(values, axis=0)
    chroma = np.linalg.norm(color[:, :, 1:] - med[1:], axis=2)
    radius = np.percentile(chroma[core], 88)
    if radius < 16:
        k = max(5, int(w * 0.13))
        near = cv2.dilate(seg, np.ones((k, k), np.uint8))
        selected = (
            (near > 0)
            & (chroma < max(9, radius * 1.8))
            & (np.abs(color[:, :, 0] - med[0]) < max(62, np.std(values[:, 0]) * 3.6))
        )
        if np.linalg.norm(med[1:] - 128) > 10:
            selected &= chroma < np.linalg.norm(med[1:] - 128) * 0.86
        # 低饱和度背景容易与黑白裤装混同，保留语义边界。
        if np.linalg.norm(med[1:] - 128) > 9:
            sel = _largest(
                cv2.morphologyEx(
                    selected.astype(np.uint8),
                    cv2.MORPH_CLOSE,
                    np.ones((3, 3), np.uint8),
                )
            )
            if 0.9 < sel.sum() / seg.sum() < 1.12:
                contours = cv2.findContours(
                    sel, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
                )[0]
                cv2.drawContours(sel, contours, -1, 1, -1)
                # 只移除与紧邻裤片明显不同的像素，避免把暗侧缝和印花挖空。
                anchor = cv2.dilate(sel, np.ones((13, 13), np.uint8))
                keep = (seg > 0) & (anchor > 0) & (chroma < max(19, radius * 2.2))
                seg = sel | keep.astype(np.uint8)
    return seg


def _smooth(values, sigma):
    return cv2.GaussianBlur(values.astype(np.float32)[:, None], (1, 0), sigma).ravel()


def _shape(alpha):
    m = alpha >= 128
    x, y, w, h = cv2.boundingRect(m.astype(np.uint8))
    if (
        w < 0.18 * m.shape[1]
        or h < 0.25 * len(m)
        or w > 0.94 * m.shape[1]
        or h > 0.97 * len(m)
    ):
        return None
    strip = m[y : y + h, x : x + w]
    rows = np.arange(h)
    left = strip.argmax(1)
    right = w - 1 - strip[:, ::-1].argmax(1)
    good = (right - left > 0.38 * w) & (rows > 0.055 * h) & (rows < 0.93 * h)
    if good.sum() < h * 0.52:
        return None

    def interp(v, ok):
        return _smooth(np.interp(rows, rows[ok], v[ok]), max(2, h * 0.056)) + x

    lo, hi = interp(left, good), interp(right, good)
    # 双腿各自的内侧边缘，合拢时以两侧中点连续过渡。
    mid = np.rint((lo + hi) / 2 - x).astype(int)
    cols = np.arange(w)
    a = w - 1 - (strip & (cols < mid[:, None]))[:, ::-1].argmax(1)
    b = (strip & (cols >= mid[:, None])).argmax(1)
    gap = good & (b - a > 0.006 * w) & (b - a < 0.4 * w) & (rows > 0.2 * h)
    center = _smooth((lo + hi) * 0.5, max(1, h * 0.075))
    if gap.sum() > 0.045 * h:
        inner_left = interp(a, gap)
        inner_right = interp(b, gap)
        strength = np.clip((rows - rows[gap][0] + 0.09 * h) / (0.16 * h), 0, 1)
        inner_left = center + (inner_left - center) * strength
        inner_right = center + (inner_right - center) * strength
    else:
        inner_left = inner_right = center
    if np.min(np.minimum(inner_left - lo, hi - inner_right)) < w * 0.09:
        return None
    top = strip.argmax(0)
    bottom = h - 1 - strip[::-1].argmax(0)

    # 去掉侧袋遮挡、鞋面和腿间背景，分别估计腰头与两个脚口。
    def curve(v, ok):
        if ok.sum() < 0.08 * w:
            return None
        return y + _smooth(np.interp(cols, cols[ok], v[ok]), max(2, w * 0.035))

    upper = curve(top, (top < 0.12 * h) & (cols > 0.22 * w) & (cols < 0.78 * w))
    lower = curve(bottom, (bottom > 0.85 * h) & (cols > 0.045 * w) & (cols < 0.955 * w))
    if upper is None or lower is None:
        return None
    return (
        (x, y, w, h),
        np.array([lo, inner_left, inner_right, hi], np.float32),
        upper,
        lower,
    )


def _warp(rgb, alpha, src, dst):
    (x, y, w, h), edges, top, bottom = dst
    (sx, sy, sw, sh), se, st, sb = src
    yy, xx = np.indices((h, w), np.float32)
    v = np.clip((yy + y - top) / (bottom - top), 0, 1)
    side = xx + x > (edges[1] + edges[2])[:, None] / 2
    left = np.where(side, edges[2, :, None], edges[0, :, None])
    right = np.where(side, edges[3, :, None], edges[1, :, None])
    u = np.clip((xx + x - left) / (right - left), 0, 1)

    def along(line, t):
        return np.interp(t, np.arange(len(line)), line).astype(np.float32)

    def map_x(row):
        a = np.where(side, along(se[2], row), along(se[0], row))
        b = np.where(side, along(se[3], row), along(se[1], row))
        return a + (b - a) * u

    mx = map_x(v * (sh - 1))
    start = along(st, mx - sx)
    end = along(sb, mx - sx)
    margin = max(4, 0.012 * sh)
    my = start + 4 + v * (end - start - 4 - margin)
    mx = map_x(my - sy)
    support = cv2.remap(alpha, mx, my, cv2.INTER_LINEAR)
    # 遮挡或弧形脚口可能将采样位置带出布面。坐标向有效裁片内反射，避免把手和背景拉进裤腿。
    inside = cv2.erode(alpha, np.ones((9, 9), np.uint8)) > 230
    if inside.any():
        _, labels = cv2.distanceTransformWithLabels(
            (~inside).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        iy, ix = np.nonzero(inside)
        tx = np.clip(np.rint(mx).astype(np.int32), 0, alpha.shape[1] - 1)
        ty = np.clip(np.rint(my).astype(np.int32), 0, alpha.shape[0] - 1)
        bad = ~inside[ty, tx]
        idx = labels[ty[bad], tx[bad]] - 1
        nx, ny = ix[idx], iy[idx]
        rx = np.clip(2 * nx - tx[bad], 0, alpha.shape[1] - 1)
        ry = np.clip(2 * ny - ty[bad], 0, alpha.shape[0] - 1)
        use = inside[ry, rx]
        mx[bad] = np.where(use, rx, nx)
        my[bad] = np.where(use, ry, ny)
    donor = cv2.remap(rgb, mx, my, cv2.INTER_CUBIC)
    return donor, support


def _render(pose, reference, generated, pm, rm, gm):
    dst, src, gen = map(_shape, (pm, rm, gm))
    if dst is None or src is None or gen is None:
        return None
    x, y, w, h = dst[0]
    roi = np.s_[y : y + h, x : x + w]
    donor, support = _warp(reference, rm, src, dst)
    base, valid = _warp(generated, gm, gen, dst)
    area = pm[roi] > 127
    coverage = float((support[area] > 127).mean())
    if coverage < 0.91 or (valid[area] > 127).mean() < 0.85:
        return None

    # 仅让已对齐的生成结果提供姿势相关的柔和光影，参考图保留实物图案、纽扣和车线。
    def light(a):
        gray = cv2.cvtColor(a, cv2.COLOR_RGB2GRAY).astype(np.float32)
        return cv2.GaussianBlur(gray, (0, 0), max(2, w * 0.026))

    shade = light(base) - light(donor)
    shade = np.clip(shade - np.median(shade[area]), -48, 48) * 0.32
    mix = (
        cv2.GaussianBlur(
            cv2.erode(support, np.ones((5, 5), np.uint8)), (0, 0), 2
        ).astype(np.float32)
        / 255
    )
    mix = np.maximum(mix, 1 - valid.astype(np.float32) / 255)
    patch = (
        base + (donor.astype(np.float32) - base) * mix[:, :, None] + shade[:, :, None]
    )
    blend = np.clip(pm[roi].astype(np.float32) / 210, 0, 1)
    out = pose.copy()
    out[roi] = (
        np.clip(pose[roi] + (patch - pose[roi]) * blend[:, :, None], 0, 255)
        .round()
        .astype(np.uint8)
    )
    return out, dict(
        coverage=round(coverage, 4), pose=dst[0], reference=src[0], generated=gen[0]
    )


def lock_pants(source, pose, garment, destination):
    """仅对明确的裤装复刻启用。其他品类和非完整取景保持原生成流程。"""

    def skip(reason):
        return dict(status="skipped", reason=reason)

    for path in (pose, garment, source):
        with Image.open(path) as im:
            if min(im.size) < 320 or im.width * im.height > 32000000:
                return skip("unsupported_size")

    def read(path):
        with Image.open(path) as im:
            return np.asarray(im.convert("RGB"))

    target = read(pose)
    try:
        pm = _segment(target, pose=True)
    except (FileNotFoundError, ImportError, ValueError):
        return skip("pants_parser_unavailable")
    if pm is None or _shape(pm) is None:
        return skip("not_pants_pose")
    reference = read(garment)
    rm = _segment(reference)
    if rm is None or _shape(rm) is None:
        return skip("not_pants_reference")
    generated = read(source)
    gm = _segment(generated, generated=True)
    rejected = dict(status="rejected", reason="pose_frame_mismatch")
    if gm is None or _shape(gm) is None:
        return rejected

    def box(m):
        x, y, w, h = cv2.boundingRect(m)
        return np.array([(x + w / 2) / m.shape[1], y / len(m), (y + h) / len(m)])

    if np.any(np.abs(box(pm) - box(gm)) > [0.18, 0.23, 0.35]):
        return rejected
    # 沿用模特图比例，在生成分辨率上重建；超大图不二次放大。
    h, w = target.shape[:2]
    if h < generated.shape[0] and generated.shape[0] ** 2 * w / h <= 24000000:
        size = (round(w * generated.shape[0] / h), generated.shape[0])
        target = cv2.resize(target, size, interpolation=cv2.INTER_CUBIC)
        pm = cv2.resize(pm, size)
    result = _render(target, reference, generated, pm, rm, gm)
    if result is None:
        return rejected
    output, audit = result
    tmp = Path(destination).with_suffix(".pants.png")
    try:
        Image.fromarray(output).save(tmp, compress_level=2)
        tmp.replace(destination)
    finally:
        tmp.unlink(missing_ok=True)
    return dict(status="applied", method="semantic_pants", **audit)
