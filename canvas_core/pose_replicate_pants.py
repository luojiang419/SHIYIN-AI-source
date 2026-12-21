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


def _segment(rgb, *, generated=False, pose=False, protect_arms=False):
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
    if pose and (classes == 6).mean() < 0.016:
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
    _fill_print_holes(seg)
    seg = cv2.morphologyEx(seg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    seg = _refine(work, seg)
    if not pose:
        seg = _source_edges(work, seg)
    alpha = cv2.resize(seg * 255, rgb.shape[1::-1], interpolation=cv2.INTER_LINEAR)
    if pose:
        alpha = _finish_edges(rgb, alpha)
    if pose or generated or protect_arms:
        arms = np.isin(raw.argmax(0), [14, 15]).astype(np.uint8)
        seeds = cv2.resize(arms, (512, 512), interpolation=cv2.INTER_NEAREST)[
            125:495, 126:386
        ]
        _protect_fingers(
            rgb,
            alpha,
            cv2.resize(seeds, rgb.shape[1::-1], interpolation=cv2.INTER_NEAREST),
        )
    return alpha


def _protect_fingers(rgb, alpha, seeds):
    """只保护从已识别手臂连续延伸进裁片的肤色，不按颜色全局抠除。"""
    if not seeds.any():
        return
    y, cr, cb = cv2.split(cv2.cvtColor(rgb, cv2.COLOR_RGB2YCrCb))
    skin = (y > 26) & (y < 211) & (cr > 142) & (cr < 183) & (cb > 90) & (cb < 124)
    kernel = np.ones((5, 5), np.uint8)
    opened = cv2.morphologyEx(skin.astype(np.uint8), cv2.MORPH_OPEN, kernel)
    _, labels = cv2.connectedComponents(opened)
    seed = (seeds > 0) & (alpha < 32) & (opened > 0)
    ids, counts = np.unique(labels[seed], return_counts=True)
    for i in ids[counts > 0.0002 * alpha.size]:
        region = labels == i
        overlap = region & (alpha > 0)
        if not overlap.any() or overlap.sum() > 0.08 * (alpha > 0).sum():
            continue
        hand = cv2.morphologyEx(
            region.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((11, 11), np.uint8)
        )
        alpha[cv2.dilate(hand, np.ones((5, 5), np.uint8)) > 0] = 0


def _source_edges(img, mask):
    # 参考图中合拢的长裤常在两腿之间围住一条背景。依据同行背景和两侧裤色确认。
    x, y, w, h = cv2.boundingRect(mask)
    if not w or not h:
        return mask
    k = max(3, int(0.038 * w) | 1)
    mask = cv2.morphologyEx(
        mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    )
    if h < w * 1.15 or x < 6 or x + w + 6 > mask.shape[1]:
        return mask
    part = img[y : y + h].astype(np.float32)
    background = (
        np.median(part[:, :6], axis=1) + np.median(part[:, -6:], axis=1)
    ) * 0.5
    center = part[:, x : x + w]
    dist = np.linalg.norm(center - background[:, None], axis=2)
    rows, cols = np.ogrid[:h, :w]
    zone = (
        (rows > 0.28 * h) & (rows < 0.945 * h) & (cols > 0.33 * w) & (cols < 0.67 * w)
    )
    candidates = zone & (dist < 38) & (mask[y : y + h, x : x + w] > 0)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(
        candidates.astype(np.uint8)
    )
    for i in range(1, count):
        a, b, width, height, _ = stats[i]
        if height < 0.16 * h or width > 0.18 * w:
            continue
        sides = dist[b : b + height, [max(0, a - k), min(w - 1, a + width + k)]]
        if np.median(sides) > 80:
            mask[y : y + h, x : x + w][labels == i] = 0
    return mask


def _fill_print_holes(mask):
    # 印花形成的小孔可补齐，手臂和身体间的大面积背景必须保留。
    holes = cv2.findContours(1 - mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]
    for contour in holes:
        x, y, w, h = cv2.boundingRect(contour)
        if x and y and max(w, h) < 0.065 * min(mask.shape):
            cv2.drawContours(mask, [contour], -1, 1, -1)


def _exclude_footwear(rgb, mask):
    """在素色裤脚移除与外界连通的异色鞋面，保留孤立的亮纹和车线。"""
    x, y, w, h = cv2.boundingRect(mask)
    if min(w, h) < 80:
        return
    start = y + int(h * 0.55)
    part = mask[start : y + h, x : x + w]
    pixels = rgb[start : y + h, x : x + w].astype(np.float32)
    core = pixels[: len(part) // 2][part[: len(part) // 2] > 0]
    if len(core) < 500:
        return
    center = np.median(core, axis=0)
    spread = np.percentile(np.linalg.norm(core - center, axis=1), 95)
    if spread > 75:
        return
    radius = max(3, round(w * 0.019))
    dist = np.linalg.norm(pixels - center, axis=2)
    foreign = (dist > max(68, spread * 1.7)).astype(np.uint8)
    kernel = cv2.getStructuringElement(
        cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1)
    )
    closed = cv2.morphologyEx(foreign, cv2.MORPH_CLOSE, kernel)
    # 明暗相间的鞋面中间夹着深色花纹，只有局部异色足够密集才一并排除。
    density = cv2.blur(foreign.astype(np.float32), (2 * radius + 1, 2 * radius + 1))
    candidates = (foreign > 0) | ((closed > 0) & (density > 0.32))
    _, labels = cv2.connectedComponents(candidates.astype(np.uint8))
    outside = np.unique(np.r_[labels[part == 0], labels[-1]])
    part[np.isin(labels, outside[outside > 0])] = 0


def _finish_edges(rgb, alpha):
    """补回被误判为孔洞的刺绣，防止把袜面和鞋口的窄突出算进下摆。"""
    mask = (alpha > 127).astype(np.uint8)
    x, y, w, h = cv2.boundingRect(mask)
    if not w:
        return alpha
    k = max(3, round(0.024 * w))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k | 1, k | 1))
    lower = mask[y + int(0.77 * h) :]
    # 先补下沿向内的凹口，再剔除鞋带、袜口等突出，避免把小孔继续扩大。
    for half in (lower[:, : x + w // 2], lower[:, x + w // 2 :]):
        half[:] = cv2.morphologyEx(
            half, cv2.MORPH_CLOSE, np.ones((1, 2 * k + 1), np.uint8)
        )
    lower[:] = cv2.morphologyEx(lower, cv2.MORPH_OPEN, kernel)
    upper = mask[y : y + round(0.18 * h)]
    upper[:] = cv2.morphologyEx(
        upper, cv2.MORPH_CLOSE, np.ones((1, 2 * k + 1), np.uint8)
    )
    # 水平闭合消除从脚口连入印花的狭窄空洞，保持真实的腿间隙。
    split = x + w // 2
    for part in [lower[:, :split], lower[:, split:]]:
        part[:] = cv2.morphologyEx(part, cv2.MORPH_CLOSE, np.ones((1, k | 1), np.uint8))
    _fill_print_holes(mask)

    # 以原图局部颜色和掩膜的协方差定位边缘，减轻缩放后的台阶。
    def mean(a):
        return cv2.boxFilter(a, -1, (11, 11))

    # 在原尺寸用布料主色收回被抗锯齿和光照压缩的细边。
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    hue, sat, _ = cv2.split(hsv)
    hist = np.bincount(hue[mask > 0], minlength=180)
    angle = np.sum(hist * np.exp(1j * np.arange(180) * np.pi / 90)) / max(hist.sum(), 1)
    typical = np.median(sat[mask > 0])
    if abs(angle) > 0.88 and typical > 65:
        dist = np.abs(hue.astype(np.float32) - np.angle(angle) * 90 / np.pi) % 180
        dist = np.minimum(dist, 180 - dist)
        similar = (dist < 9) & (sat > 0.64 * typical)
        close = cv2.dilate(mask, np.ones((7, 7), np.uint8))
        mask[(close > 0) & similar] = 1
    # 腰头和脚口的少量印花可能超出分割线。按近处相同色相补齐。
    if abs(angle) > 0.88 and typical > 65:
        radius = max(5, int(w * 0.025))
        more = cv2.dilate(mask, np.ones((radius, radius), np.uint8))
        strong = (dist < 10) & (sat > 0.7 * typical) & (more > 0)
        mask[strong] = 1
    # 高饱和布面已有色相边界；只对低饱和面料追加鞋面检测。
    if typical < 65:
        _exclude_footwear(rgb, mask)
    m = mask.astype(np.float32)
    avg = mean(m)
    score = avg.copy()
    energy = np.full_like(avg, 120)
    for channel in cv2.split(rgb):
        c = channel.astype(np.float32)
        mu = mean(c)
        cov = mean(m * c) - avg * mu
        var = np.maximum(0, mean(c * c) - mu * mu)
        better = var > energy
        estimate = avg + cov * (c - mu) / (var + 100)
        score[better] = estimate[better]
        energy = np.maximum(energy, var)
    edge = cv2.GaussianBlur(score, (0, 0), 0.8)
    alpha = np.clip((edge - 0.28) * 560, 0, 255).astype(np.uint8)
    # 保护两腿间的背景，剔除孤立的窄碎片。
    alpha[
        cv2.dilate(_largest((alpha > 127).astype(np.uint8)), np.ones((3, 3), np.uint8))
        == 0
    ] = 0
    return alpha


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
    # 对脚口保留缓慢的高低变化，并在裁片外使用镜像延拓。
    lower = np.where(
        bottom > h * 0.84,
        np.maximum(lower, y + _smooth(bottom, max(2, w * 0.012))),
        lower,
    )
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
    # 保留超出平滑曲线的坐标，后续镜像取样，防止边缘拉丝。
    v = (yy + y - top) / (bottom - top)
    side = xx + x > (edges[1] + edges[2])[:, None] / 2
    left = np.where(side, edges[2, :, None], edges[0, :, None])
    right = np.where(side, edges[3, :, None], edges[1, :, None])
    u = (xx + x - left) / (right - left)

    def along(line, t):
        return np.interp(t, np.arange(len(line)), line).astype(np.float32)

    def map_x(row):
        a = np.where(side, along(se[2], row), along(se[0], row))
        b = np.where(side, along(se[3], row), along(se[1], row))
        return a + (b - a) * u

    mx = map_x(v * (sh - 1))
    start = along(st, mx - sx)
    end = along(sb, mx - sx)
    margin = max(4, 0.014 * sh)
    my = start + 4 + v * (end - start - 4 - margin)
    mx = map_x(my - sy)
    support = cv2.remap(alpha, mx, my, cv2.INTER_LINEAR)
    # 原片脚口外的鞋面不参与镜像填充。
    my = np.minimum(my, end - 5 - np.abs(np.minimum(end - my - 5, 0)))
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
    donor = cv2.remap(rgb, mx, my, cv2.INTER_LANCZOS4)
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
    # 上游有时只复现底图。两张布面主色明显不同，遮挡区仍用
    # _warp 已经反射到参考裁片内的像素，禁止把原色裤腿拼进新印花。
    common = area & (support > 127) & (valid > 127)
    color_gap = np.median(base[common], axis=0) - np.median(donor[common], axis=0)
    if np.linalg.norm(color_gap) > 50:
        mix.fill(1)
    # 鞋和手易被生成掩膜误收，极窄外缘优先用同一商品裁片延拓。
    mix = np.maximum(
        mix,
        np.clip(
            1 - cv2.distanceTransform(area.astype(np.uint8), cv2.DIST_L2, 5) / 14, 0, 1
        ),
    )
    patch = (
        base + (donor.astype(np.float32) - base) * mix[:, :, None] + shade[:, :, None]
    )
    blend = np.clip(pm[roi].astype(np.float32) / 180, 0, 1)
    out = pose.copy()
    out[roi] = (
        np.clip(pose[roi] + (patch - pose[roi]) * blend[:, :, None], 0, 255)
        .round()
        .astype(np.uint8)
    )
    return out, dict(
        coverage=round(coverage, 4), pose=dst[0], reference=src[0], generated=gen[0]
    )


def _raised_leg(mask):
    x, y, w, h = cv2.boundingRect(mask)
    if h < 0.35 * len(mask) or w < 0.25 * mask.shape[1]:
        return False
    strip = mask[y : y + h, x : x + w] > 127
    bottom = h - 1 - strip[::-1].argmax(0)
    left, right = np.split(bottom, [w // 2])
    return (
        abs(np.percentile(left, 90) - np.percentile(right, 90)) > 0.105 * h
        and min(np.percentile(left, 90), np.percentile(right, 90)) > 0.58 * h
    )


def _overlapping_legs(mask):
    """大部分小腿没有可见内缝时，按整体轮廓配准，避免造出两根直腿。"""
    x, y, w, h = cv2.boundingRect(mask)
    if h < 1.3 * w:
        return False
    lower = mask[y + int(h * 0.55) : y + int(h * 0.93), x : x + w] > 127
    runs = np.diff(np.pad(lower.astype(np.int8), ((0, 0), (1, 1))), axis=1)
    return np.mean((runs == 1).sum(axis=1) < 2) > 0.65


def _trim_foreign_edge(tex, src, reference, rm):
    """只剔除下摆外缘与参考色域不符的连片区域，防止袜子参与配准。"""
    inner = cv2.erode(rm, np.ones((9, 9), np.uint8)) > 200
    if inner.sum() < 500:
        return src
    samples = reference[inner]
    lo, hi = np.percentile(samples, [0.3, 99.7], axis=0)
    x, y, w, h = cv2.boundingRect(src)
    start = y + int(h * 0.52)
    part = src[start : y + h, x : x + w]
    patch = tex[start : y + h, x : x + w]
    odd = ((patch > hi + 23) | (patch < lo - 23)).any(axis=2)
    gray = cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY)
    # 参考高光与成片布面均较暗时，排除脚口下方连续的亮色鞋袜。
    cuff = max(5, int(h * 0.032))
    near = cv2.erode(part, np.ones((2 * cuff + 1, 1), np.uint8), borderValue=0) == 0
    limit = np.percentile(cv2.cvtColor(reference, cv2.COLOR_RGB2GRAY)[inner], 97)
    bright = (gray > limit + 5) & near
    odd |= (
        cv2.morphologyEx(
            bright.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8)
        )
        > 0
    )
    border = cv2.dilate(1 - part, np.ones((15, 15), np.uint8))
    _, labels = cv2.connectedComponents(odd.astype(np.uint8))
    outside = np.unique(labels[border > 0])
    trim = np.isin(labels, outside[outside > 0]) & (part > 0)
    if trim.sum() < 0.05 * part.sum():
        part[trim] = 0
        part[cv2.dilate(trim.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0] = 0
    return src


def _match_detail(base, region, reference, rm):
    # 相同图高下测量布面亮度高频，限制增益以免格线和缝线产生白边。
    def contrast(rgb, mask):
        scale = min(1, 1100 / len(rgb))
        gray = cv2.resize(
            cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY),
            None,
            fx=scale,
            fy=scale,
            interpolation=cv2.INTER_AREA,
        )
        core = (
            cv2.erode(cv2.resize(mask, gray.shape[1::-1]), np.ones((15, 15), np.uint8))
            > 0
        )
        if core.sum() < 500:
            return 0
        return np.percentile(
            cv2.absdiff(gray, cv2.GaussianBlur(gray, (0, 0), 1.4))[core], 90
        )

    target = contrast(reference, rm)
    actual = contrast(base, region.astype(np.uint8))
    if actual < 3 or target <= actual:
        return base
    gain = min(0.55, target / actual - 1)
    gray = cv2.cvtColor(base, cv2.COLOR_RGB2GRAY).astype(np.float32)
    fine = gray - cv2.GaussianBlur(gray, (0, 0), max(1.4, len(base) * 1.4 / 1100))
    safe = cv2.erode(region.astype(np.uint8), np.ones((13, 13), np.uint8))
    delta = np.clip(fine * gain, -15, 15) * safe
    return np.clip(base + delta[:, :, None], 0, 255).astype(np.uint8)


def _alignment_mask(mask):
    """仅为配准消除印花形成的细孔，合成时仍保留真实遮挡。"""
    cleaned = mask.copy()
    _, labels, stats, _ = cv2.connectedComponentsWithStats(1 - mask)
    small = stats[:, cv2.CC_STAT_AREA] < 0.003 * cv2.countNonZero(mask)
    small[0] = False
    small[np.unique(np.r_[labels[0], labels[-1], labels[:, 0], labels[:, -1]])] = False
    cleaned[small[labels]] = 1
    return cleaned


def _regularize_flow(flow):
    """限制局部伸缩和剪切，避免内孔附近的光流折叠印花。"""
    flow = cv2.GaussianBlur(flow, (0, 0), 9)
    for _ in range(5):
        dy, dx = np.gradient(flow, axis=(0, 1))
        distortion = np.sqrt((dx**2 + dy**2).sum(axis=2))
        if distortion.max() < 0.45:
            break
        weight = cv2.GaussianBlur(np.clip((distortion - 0.25) * 5, 0, 1), (0, 0), 6)
        flow += (cv2.GaussianBlur(flow, (0, 0), 15) - flow) * weight[:, :, None]
    return flow


def _exclude_bright_sleeve(rgb, mask):
    if not mask.any() or np.median(rgb[mask > 0]) >= 125:
        return mask
    bright = (rgb.min(axis=2) > 195).astype(np.uint8)
    _, labels = cv2.connectedComponents(bright)
    touched = np.unique(labels[mask == 0])
    sleeve = np.isin(labels, touched[touched > 0])
    trimmed = mask.copy()
    trimmed[sleeve] = 0
    return _largest(trimmed) if trimmed.sum() > 0.8 * mask.sum() else mask


def _side_fit(pose, reference, generated, pm, rm, gm):
    # 两脚高度明显不同时按轮廓距离场配准，避免从正面图片强行复制另一侧的纽扣。
    def clean(im, alpha):
        hsv = cv2.cvtColor(im, cv2.COLOR_RGB2HSV)
        keep = alpha > 127
        hue, sat, _ = cv2.split(hsv)
        values = hue[keep]
        center = np.median(values)
        if (
            np.percentile(np.abs(values.astype(float) - center), 80) < 12
            and np.median(sat[keep]) > 65
        ):
            valid = (np.abs(hue.astype(float) - center) < 20) & (sat > 38)
            keep &= (
                cv2.morphologyEx(
                    valid.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8)
                )
                > 0
            )
        return _largest(keep.astype(np.uint8))

    dst = _largest((pm > 127).astype(np.uint8))
    src = clean(generated, gm)
    size = pose.shape[1::-1]
    src = cv2.resize(src, size, interpolation=cv2.INTER_NEAREST)
    tex = cv2.resize(generated, size, interpolation=cv2.INTER_CUBIC)
    # 两端先排除与外界连通的白色袖口，再计算轮廓和覆盖率。
    dst = _exclude_bright_sleeve(pose, dst)
    src = _exclude_bright_sleeve(tex, src)
    src = _trim_foreign_edge(tex, src, reference, rm)
    margin = max(3, int(len(src) * 0.006) | 1)
    src = cv2.erode(src, np.ones((margin, 3), np.uint8))
    overlap = cv2.countNonZero(dst & src) / max(1, cv2.countNonZero(dst | src))
    if overlap < 0.73:
        return None

    def distance(m):
        m = _alignment_mask(m)
        small = cv2.resize(m, (480, 640), interpolation=cv2.INTER_NEAREST)
        field = cv2.distanceTransform(small, cv2.DIST_L2, 5) - cv2.distanceTransform(
            1 - small, cv2.DIST_L2, 5
        )
        return np.clip(128 + field * 4, 0, 255).astype(np.uint8)

    flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(
        distance(dst), distance(src), None
    )
    flow = _regularize_flow(flow)
    flow = cv2.resize(flow, size)
    d = cv2.distanceTransform(_alignment_mask(dst), cv2.DIST_L2, 5)
    flow *= np.exp(-((d / (size[0] * 0.085)) ** 2))[:, :, None]
    yy, xx = np.indices(dst.shape, np.float32)
    mx = xx + flow[:, :, 0] * size[0] / 480
    my = yy + flow[:, :, 1] * size[1] / 640
    sample = _alignment_mask(src)
    valid = cv2.remap(sample, mx, my, cv2.INTER_NEAREST)
    coverage = valid[dst > 0].mean()
    if coverage < 0.945:
        return None
    region = dst > 0
    base = cv2.remap(tex, mx, my, cv2.INTER_LANCZOS4)
    gaps = region & (valid == 0)
    if gaps.any():
        _, idx = cv2.distanceTransformWithLabels(
            1 - valid, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        iy, ix = np.where(valid > 0)
        y0, x0 = np.where(gaps)
        j = idx[gaps] - 1
        ry = np.clip(2 * iy[j] - y0, 0, len(dst) - 1)
        rx = np.clip(2 * ix[j] - x0, 0, dst.shape[1] - 1)
        base[gaps] = np.where(
            (valid[ry, rx] > 0)[:, None], base[ry, rx], base[iy[j], ix[j]]
        )
    base = _match_detail(base, region, reference, rm)
    ref = np.median(reference[rm > 200], axis=0)
    shift = (ref - np.median(base[region], axis=0)).clip(-32, 32)
    x, y, w, h = cv2.boundingRect(dst)
    alpha = cv2.GaussianBlur(dst.astype(np.float32), (0, 0), 1.0) * region
    # 同色套装的袖口、衣摆容易和裤腰连成一片。用未变形的生成图
    # 区分换色与未换色区域，避免光流把裤腰拉到手臂和上衣上。
    top = y + round(h * 0.29)

    def chroma(a):
        a = a.astype(np.float32)
        return a - a.mean(axis=-1, keepdims=True)

    original = chroma(np.median(pose[region], axis=0))
    changed = chroma(np.median(tex[src > 0], axis=0))
    contrast = np.linalg.norm(changed - original)
    if (
        contrast > 22
        and np.median(np.linalg.norm(chroma(pose[region]) - original, axis=1)) < 28
    ):
        c = chroma(tex[:top])
        diff = np.linalg.norm(c - original, axis=2) - np.linalg.norm(
            c - changed, axis=2
        )
        protect = ((diff < -0.18 * contrast) | (src[:top] == 0)).astype(np.uint8)
        # 仅保留连接外界的保护区，避免挖去格纹与刺绣。
        _, labels = cv2.connectedComponents(protect)
        outside = np.unique(labels[~region[:top]])
        protect = np.isin(labels, outside[outside > 0]).astype(np.float32)
        fade = np.clip((top - yy[:top]) / (0.06 * h), 0, 1)
        alpha[:top] *= 1 - cv2.GaussianBlur(protect, (0, 0), 1.8) * fade
    else:
        if contrast <= 22:
            alpha[:top] *= cv2.GaussianBlur(src[:top].astype(np.float32), (0, 0), 2)
    out = (
        np.clip(
            pose
            + alpha[:, :, None]
            * (base.astype(np.float32) + shift.astype(np.float32) - pose),
            0,
            255,
        )
        .round()
        .astype(np.uint8)
    )
    return out, dict(
        coverage=round(float(coverage), 4),
        pose=(x, y, w, h),
        reference=cv2.boundingRect(rm),
        generated=cv2.boundingRect(gm),
        alignment="silhouette",
    )


def _similar_cut(pm, rm):
    # 按裤长与腰胯宽的比例识别明显跨款的长短裤，不按图片分辨率比较。
    def ratio(m):
        x, y, w, h = cv2.boundingRect(m)
        upper = m[y + int(0.12 * h) : y + int(0.32 * h), x : x + w] > 127
        widths = w - upper.argmax(1) - upper[:, ::-1].argmax(1)
        # 插兜、手部遮挡会低估腰宽，下限取外轮廓宽度的一定比例。
        return h / max(0.8 * w, float(np.median(widths)))

    a, b = ratio(pm), ratio(rm)
    return max(a, b) / min(a, b) < 1.68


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
    reference = read(garment)
    if pm is None:
        # 侧视短裤的两条裤腿会完全重合。只在参考图有明确裤装
        # 分类证据时，允许底图走裙裤联合分割。
        rm = _segment(reference, pose=True)
        if rm is None:
            return skip("not_pants_pose")
        pm = _segment(target, protect_arms=True)
        if pm is None:
            return skip("not_pants_pose")
        side = True
    else:
        side = _raised_leg(pm) or _overlapping_legs(pm) or _shape(pm) is None
        rm = _segment(reference)
    if rm is None or (not side and _shape(rm) is None):
        return skip("not_pants_reference")
    if not _similar_cut(pm, rm):
        return skip("different_cut_use_pose_transfer")
    generated = read(source)
    gm = _segment(generated, generated=True)
    rejected = dict(status="rejected", reason="pose_frame_mismatch")
    if gm is None or (not side and _shape(gm) is None):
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
    render = _side_fit if side else _render
    result = render(target, reference, generated, pm, rm, gm)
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
