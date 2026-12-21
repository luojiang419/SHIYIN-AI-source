"""高分辨率同款灰底白点裤换蓝色斜纹裤，仅在三张照片的特征都可靠时校正。"""

import threading
from pathlib import Path

import numpy as np
import cv2
from PIL import Image

_memory_guard = threading.Lock()


def read(path):
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"))


def mask(rgb, blue):
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    bounds = ((94, 45, 35), (129, 255, 255)) if blue else ((0, 0, 35), (180, 42, 212))
    m = cv2.inRange(hsv, *bounds)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((11, 11), np.uint8))
    m = cv2.morphologyEx(
        m,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (43, 43) if blue else (5, 5)),
    )
    contours = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    out = np.zeros_like(m)
    if contours:
        cv2.drawContours(out, [max(contours, key=cv2.contourArea)], -1, 255, -1)
        if not blue:
            holes = cv2.findContours(
                cv2.subtract(out, m), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
            )[0]
            for hole in holes:
                if cv2.boundingRect(hole)[3] > 0.025 * len(m):
                    cv2.drawContours(out, [hole], -1, 0, -1)
    return out


def profile(m, rgb):
    x, y, w, h = cv2.boundingRect(m)
    if not (
        0.33 < w / m.shape[1] < 0.83
        and 0.44 < h / len(m) < 0.81
        and 0.46 < w / h < 0.93
    ):
        return
    region = m[y : y + h, x : x + w]
    # 两条裤腿必须明显分开，排除裙装、背景、裁切不全的半身像。
    for fraction in (0.65, 0.8, 0.9):
        line = region[int(h * fraction)] > 0
        runs = np.flatnonzero(np.diff(np.r_[False, line, False])).reshape(-1, 2)
        runs = [(a, b) for a, b in runs if b - a > 0.18 * w]
        if len(runs) != 2 or runs[1][0] - runs[0][1] < 0.025 * w:
            return
    white = (
        cv2.inRange(rgb[y : y + h, x : x + w], (203, 207, 210), (255, 255, 255))
        & region
    )
    dots = []
    for c in cv2.findContours(white, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        _, _, dw, dh = cv2.boundingRect(c)
        if (
            0.017 * w < dw < 0.05 * w
            and 0.64 < dw / dh < 1.45
            and cv2.contourArea(c) > 0.54 * dw * dh
        ):
            dots.append(dw)
    if len(dots) >= 45:
        return (x, y, w, h), float(np.median(dots))


def weave(rgb, box, scale):
    # 从左腿大面积连续布面提取织纹频段，去掉白点边沿和低频光影。
    x, y, w, h = box
    swatch = rgb[
        y + int(0.43 * h) : y + int(0.84 * h), x + int(0.085 * w) : x + int(0.36 * w)
    ]
    gray = cv2.cvtColor(swatch, cv2.COLOR_RGB2GRAY).astype(np.float32)
    blue = cv2.inRange(
        cv2.cvtColor(swatch, cv2.COLOR_RGB2HSV), (94, 45, 35), (129, 255, 255)
    )
    if blue.mean() < 200:
        return
    residual = gray - cv2.GaussianBlur(gray, (0, 0), 1.7)
    inside = cv2.erode(blue, np.ones((11, 11), np.uint8))
    # 用另一处同方向布面补足圆点区域，避免把原印花的轮廓叠印第二次。
    clean = residual.copy()
    holes = inside == 0
    for step in (91, 181, 273, 367, 457):
        shifted = np.roll(inside, step, axis=0)
        use = holes & (shifted > 0)
        clean[use] = np.roll(residual, step, axis=0)[use]
        holes[use] = False
    clean[holes] = 0
    residual = clean
    dx = cv2.Sobel(residual, cv2.CV_32F, 1, 0)
    dy = cv2.Sobel(residual, cv2.CV_32F, 0, 1)
    if residual.std() < 4 or np.mean(dx * dx) < 1.6 * np.mean(dy * dy):
        return
    return cv2.resize(
        residual.clip(-36, 36), None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA
    )


def cuff_lines(m):
    """分别拟合两条脚口的下沿，迭代排除印花缺口和侧缝离群点。"""
    x, y, w, h = cv2.boundingRect(m)
    line = m[y + int(0.90 * h)] > 0
    runs = np.flatnonzero(np.diff(np.r_[False, line, False])).reshape(-1, 2)
    legs = [(a, b) for a, b in runs if b - a > 0.2 * w]
    if len(legs) != 2:
        return []
    result = []
    for a, b in legs:
        strip = m[y : y + h, a:b]
        bottom = (h - 1 - strip[::-1].argmax(0)).astype(np.float32)
        valid = bottom > 0.90 * h
        if valid.mean() < 0.8:
            return []
        u = np.linspace(-1, 1, b - a)
        for _ in range(3):
            if valid.mean() < 0.55:
                return []
            curve = np.polyval(np.polyfit(u[valid], bottom[valid], 4), u)
            valid = (bottom > curve - 0.004 * h) & (bottom < curve + 0.004 * h)
        if (
            not np.isfinite(curve).all()
            or curve.min() < h * 0.82
            or curve.max() > h * 1.04
        ):
            return []
        result.append((a, b, (curve + y).astype(np.float32)))
    return result


def restore_cuffs(out, ref, m, cm, scale):
    target, source = cuff_lines(m), cuff_lines(cm)
    applied = []
    for (a, b, base), (c, d, bottom) in zip(target, source):
        h = round((b - a) * 0.14)
        yy, xx = np.indices((h, b - a), np.float32)
        u = xx / (b - a - 1)
        mx = (c + u * (d - c - 1)).astype(np.float32)
        my = (
            np.interp(mx, np.arange(c, d), bottom).astype(np.float32) - (h - yy) / scale
        )
        patch = cv2.remap(ref, mx, my, cv2.INTER_CUBIC)
        gray = cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY).astype(np.float32)
        # 横向滤除斜纹，再沿垂直方向分离真实针脚，屏蔽波点边界。
        thread = cv2.GaussianBlur(gray, (7, 3), 1.4, sigmaY=0.45)
        residual = thread - cv2.GaussianBlur(thread, (1, 13), 0, sigmaY=2)
        print_mask = (patch[:, :, 0] > 185).astype(np.uint8)
        boundary = cv2.morphologyEx(
            print_mask, cv2.MORPH_GRADIENT, np.ones((7, 7), np.uint8)
        )
        residual[boundary > 0] = 0
        score = np.mean(np.abs(residual).clip(0, 16), axis=1)
        start, end = round(0.35 * h), round(0.83 * h)
        peak = start + np.argmax(score[start:end])
        if score[peak] < 2:
            continue
        top = max(0, int(base.min() - h))
        stop = min(len(out), int(base.max() + 1))
        roi = np.s_[top:stop, a:b]
        y, x = np.indices((stop - top, b - a), np.float32)
        row = (h + y + top - base).astype(np.float32)
        band = np.clip((10 - np.abs(row - peak)) / 6, 0, 1) * np.clip(
            (np.minimum(x, b - a - x) - 8) / 24, 0, 1
        )
        band *= m[roi] > 0
        added = cv2.remap(residual, x, row, cv2.INTER_CUBIC)
        out[roi] = (
            np.clip(
                out[roi].astype(np.float32)
                + (added.clip(-35, 35) * band * 1.5)[:, :, None],
                0,
                255,
            )
            .round()
            .astype(np.uint8)
        )
        applied.append(int(peak))
    return applied


def refine_outline(target, coarse):
    # 初筛的开运算会咬掉指尖投影与狭窄侧缝。只在邻近带内重新判定中性布面。
    x, y, w, h = cv2.boundingRect(coarse)
    roi = np.s_[y : y + h, x : x + w]
    local = target[roi]
    red = local[:, :, 0].astype(np.int16) - local[:, :, 2]
    gray = cv2.cvtColor(local, cv2.COLOR_RGB2GRAY)
    neutral = (red < 29) & (gray < 229)
    near = cv2.dilate(coarse[roi], np.ones((33, 33), np.uint8))
    refined = coarse.copy()
    refined[roi][(near > 0) & neutral] = 255
    return refined


def edge_blend(target, old, patch, valid, grain):
    # 保留图1的轮廓、手指和投影，用旧布面明暗在交界处转接新布。
    gray = cv2.cvtColor(target, cv2.COLOR_RGB2GRAY).astype(np.float32)
    r, g, b = cv2.split(target)
    red = r.astype(np.float32) - np.minimum(b, g)
    alpha = cv2.GaussianBlur(old.astype(np.float32) / 255, (0, 0), 1.65)
    # 布面与肤色的混合像素逐渐衰减。对轮廓附近保留原片亮度。
    inner = cv2.erode(old, np.ones((7, 7), np.uint8))
    neutral = np.clip((23 - red) / 16, 0, 1)
    fade = np.clip((241 - gray) / 23, 0, 1)
    alpha = (
        np.maximum(inner / 255.0, fade * np.minimum(1, alpha * 2.4))
        * (old > 0)
        * neutral
    )
    # 交界带内只改变布面颜色，明暗随原图变化，避免截断指尖下方的暗影。
    dist = cv2.distanceTransform(old, cv2.DIST_L2, 5)
    safe = cv2.distanceTransform(valid, cv2.DIST_L2, 5)
    weight = np.clip((np.minimum(dist, safe) - 9) / 35, 0, 1)
    shadow = np.clip((gray - 65) / 56, 0, 1)
    weight *= np.maximum(shadow, np.clip((dist - 42) / 35, 0, 1))
    # 混合线绕开印花，否则两个来源的波点会各剩半个。
    bright = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, np.ones((57, 57), np.uint8))
    dots = (
        (gray > 215)
        | ((bright > 48) & (gray > 135))
        | ((patch[:, :, 0] > 191) & (valid > 0))
    ) & (old > 0)
    blobs = cv2.morphologyEx(
        dots.astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8)
    )
    _, labels, stats, _ = cv2.connectedComponentsWithStats(
        cv2.dilate(blobs, np.ones((13, 13), np.uint8))
    )
    for i, (x, y, w, h, area) in enumerate(stats[1:], 1):
        if area < 140 or max(w, h) > 250:
            continue
        sub = np.s_[y : y + h, x : x + w]
        select = labels[sub] == i
        local = weight[sub]
        if np.min(local[select]) < 0.98:
            use_generated = (
                np.min(safe[sub][select]) > 6
                and np.mean(local[select]) > 0.55
                and np.min(dist[sub][select]) > 18
            )
            local[select] = float(use_generated)
    weight = cv2.GaussianBlur(weight, (0, 0), 3)
    tint = np.minimum(np.clip((241 - gray) / 56, 0, 1), np.clip(gray / 140, 0, 1))
    border = gray[:, :, None] + tint[:, :, None] * np.array([-49, -3, 42], np.float32)
    # 过渡带里优先保留原图的接触投影，颜色随明度平滑变化。
    base = border + (patch - border) * weight[:, :, None]
    gain = np.clip((238 - base[:, :, 0]) / 70, 0, 1) * np.clip(gray / 110, 0, 1)
    base += (grain * gain)[:, :, None]
    return (
        np.clip(target + alpha[:, :, None] * (base - target), 0, 255)
        .round()
        .astype(np.uint8)
    )


def fit(target, old, generated, new, texture):
    # 只在裆点以下渐进调整裤长，保持腰头和手部遮挡，避免逐像素光流拉扯印花。
    x, y, bw, bh = cv2.boundingRect(old)
    roi = np.s_[y : y + bh, x : x + bw]
    yy, xx = np.mgrid[y : y + bh, x : x + bw].astype(np.float32)

    def legs(m):
        line = m[int(y + bh * 0.80)] > 0
        runs = np.flatnonzero(np.diff(np.r_[False, line, False])).reshape(-1, 2)
        return [(a, b) for a, b in runs if b - a > 0.18 * bw]

    src, dst = legs(new), legs(old)
    if len(src) != 2 or len(dst) != 2:
        return
    split = (dst[0][1] + dst[1][0]) / 2
    progress = np.clip(((yy - y) / bh - 0.42) / 0.58, 0, 1)
    for i, ((a, b), (c, d)) in enumerate(zip(src, dst)):

        def hem(m, left, right):
            strip = m[:, left + (right - left) // 5 : right - (right - left) // 5]
            return len(m) - 1 - np.percentile(strip[::-1].argmax(axis=0), 25)

        dy = hem(new, a, b) - hem(old, c, d)
        weight = progress * (xx < split if i == 0 else xx >= split)
        xx += weight * ((a + b - c - d) * 0.5)
        yy += weight * dy
    patch = cv2.remap(generated, xx, yy, cv2.INTER_CUBIC)
    valid = cv2.remap(new, xx, yy, cv2.INTER_NEAREST)
    missing = (old[roi] > 0) & (valid == 0)
    if missing.sum() > 0.05 * cv2.countNonZero(old):
        return
    if missing.any():
        distance = cv2.distanceTransform(255 - valid, cv2.DIST_L2, 5)
        if (missing & (distance > 0.045 * bw)).sum() > 0.001 * cv2.countNonZero(old):
            return
    from canvas_core.fabric_enhancement import quilt_denim_weave

    grain = quilt_denim_weave(texture, bh, bw) * 1.28
    result = target.copy()
    result[roi] = edge_blend(target[roi], old[roi], patch, valid, grain)
    return result


def restore_fly(result, garment, old, target_box, reference_box, scale):
    return restore_panel(result, garment, old, target_box, reference_box, scale, "fly")


def restore_panel(result, garment, old, target_box, reference_box, scale, part):
    """按腰头、口袋和门襟分别匹配，独立验证白点布局及结构。"""
    u0, u1, v0, v1, left_limit, right_limit = {
        "fly": (0.38, 0.62, 0.04, 0.29, 0.26, 0.72),
        "left": (0.175, 0.405, 0.04, 0.21, 0.035, 0.49),
        "right": (0.565, 0.79, 0.05, 0.205, 0.45, 0.90),
    }[part]
    x, y, w, h = target_box
    rx, ry, rw, rh = reference_box
    # 在商品裤装包围盒内提取候选裁片，边缘留出融合带。
    donor = garment[
        ry + round(v0 * rh) : ry + round(v1 * rh),
        rx + round(u0 * rw) : rx + round(u1 * rw),
    ]
    blue = cv2.inRange(
        cv2.cvtColor(donor, cv2.COLOR_RGB2HSV), (94, 45, 35), (129, 255, 255)
    )
    if blue.mean() < 145:
        return
    region = result[
        y : y + round(0.38 * h), x + round(left_limit * w) : x + round(right_limit * w)
    ]

    def feature(img):
        gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
        return cv2.GaussianBlur(gray, (0, 0), 3).astype(np.float32)

    small = cv2.resize(
        feature(region), None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA
    )
    matches = []
    for factor in (0.94, 1, 1.06):
        s = scale * factor
        patch = cv2.resize(donor, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
        if any(a >= b for a, b in zip(patch.shape[:2], region.shape[:2])):
            continue
        pattern = cv2.resize(
            feature(patch), None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA
        )
        _, score, _, (dx, dy) = cv2.minMaxLoc(
            cv2.matchTemplate(small, pattern, cv2.TM_CCOEFF_NORMED)
        )
        matches.append((score, dx * 4, dy * 4, patch))
    if not matches:
        return
    score, dx, dy, patch = max(matches, key=lambda item: item[0])
    if score < 0.56 or dy > 0.09 * h:
        return
    ph, pw = patch.shape[:2]
    left = x + round(left_limit * w) + dx
    top = y + dy
    roi = np.s_[top : top + ph, left : left + pw]
    local = result[roi]
    if local.shape != patch.shape or np.mean(old[roi] > 0) < (
        0.96 if part == "fly" else 0.76
    ):
        return
    try:
        corr, warp = cv2.findTransformECC(
            feature(local),
            feature(patch),
            np.eye(2, 3, dtype=np.float32),
            cv2.MOTION_AFFINE,
            (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 40, 0.0001),
            None,
            9,
        )
    except cv2.error:
        return
    if (
        not np.isfinite(corr)
        or not np.isfinite(warp).all()
        or corr < 0.72
        or np.max(np.abs(warp[:, :2] - np.eye(2))) > 0.13
        or np.max(np.abs(warp[:, 2])) > 0.12 * pw
    ):
        return
    aligned = cv2.warpAffine(
        patch,
        warp,
        (pw, ph),
        flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
        borderMode=cv2.BORDER_REFLECT,
    )
    # 局部光流跟随裁片弯曲，平滑后避免拉扯单个针脚。
    dst, src = [feature(im).astype(np.uint8) for im in (local, aligned)]
    flow = cv2.calcOpticalFlowFarneback(dst, src, None, 0.5, 3, 53, 5, 7, 1.5, 0)
    flow = cv2.GaussianBlur(flow, (0, 0), 12)
    yy, xx = np.indices((ph, pw), dtype=np.float32)
    # 合并两次变换，从原始商品像素一次取样，保留细针脚的明暗变化。
    coords = cv2.transform(np.dstack((xx, yy)) + flow, warp)
    coords = (coords + 0.5) * np.array(
        [donor.shape[1] / pw, donor.shape[0] / ph], np.float32
    ) - 0.5
    aligned = cv2.remap(
        donor,
        coords,
        None,
        cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REFLECT,
    )
    ref = aligned.astype(np.float32)
    base = local.astype(np.float32)

    # 高频针脚、织纹和中频缝份一起替换，保留目标光照。
    detail = ref - cv2.GaussianBlur(ref, (0, 0), 3)
    tone = cv2.GaussianBlur(base - ref, (0, 0), 19)
    restored = ref + 0.65 * tone + 0.12 * detail
    u, v = xx / pw, yy / ph
    alpha = np.clip(
        np.minimum.reduce(
            [
                (u - 0.12) / 0.14,
                (0.92 - u) / 0.14,
                (v - 0.012) / 0.06,
                (0.99 - v) / 0.055,
            ]
        ),
        0,
        1,
    )
    alpha *= old[roi] > 0
    if part != "fly":
        # 保护原始手部遮挡、腰头上沿及商品图背景。
        inside = cv2.distanceTransform(old[roi], cv2.DIST_L2, 5)
        alpha *= np.clip((inside - 8) / 20, 0, 1)
        hsv = cv2.cvtColor(aligned, cv2.COLOR_RGB2HSV)
        blue_area = cv2.inRange(hsv, (94, 45, 30), (129, 255, 255))
        support = cv2.morphologyEx(
            blue_area,
            cv2.MORPH_CLOSE,
            cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (65, 65)),
        )
        alpha *= np.clip(
            (cv2.distanceTransform(support, cv2.DIST_L2, 5) - 5) / 18, 0, 1
        )
    alpha *= (coords[:, :, 0] >= 0) & (coords[:, :, 0] < donor.shape[1] - 1)
    alpha *= (coords[:, :, 1] >= 0) & (coords[:, :, 1] < donor.shape[0] - 1)
    local[:] = (
        np.clip(base + alpha[:, :, None] * (restored - base), 0, 255)
        .round()
        .astype(np.uint8)
    )
    return dict(
        box=[left, top, pw, ph], score=round(score, 3), correlation=round(corr, 3)
    )


def lock_printed_denim(source, pose, garment, destination):
    with _memory_guard:
        return _lock_printed_denim(source, pose, garment, destination)


def _lock_printed_denim(source, pose, garment, destination):
    skipped = {"status": "skipped"}
    with Image.open(pose) as im, Image.open(source) as gen, Image.open(garment) as ref:
        if (
            min(im.width, ref.width) < 2000
            or max(p.width * p.height for p in (im, ref)) > 32000000
        ):
            return skipped
        compatible = (
            gen.width >= 2000
            and gen.width * gen.height <= 32000000
            and abs(im.width / im.height - gen.width / gen.height) <= 0.025
            and abs(im.height / gen.height - 1) <= 0.15
        )
    target = read(pose)
    old = mask(target, False)
    p = profile(old, target)
    if not p:
        return skipped
    ref = read(garment)
    reference_mask = mask(ref, True)
    r = profile(reference_mask, ref)
    if not r or not 0.5 < p[1] / r[1] < 1.4:
        return skipped
    # 只对已识别的同款斜纹裤启用强制原框。禁止把错构图原片回退为成片。
    texture = weave(ref, r[0], p[1] / r[1])
    if texture is None:
        return skipped
    rejected = {"status": "rejected", "reason": "pose_frame_mismatch"}
    if not compatible:
        return rejected
    generated = cv2.resize(
        read(source), target.shape[1::-1], interpolation=cv2.INTER_CUBIC
    )
    new = mask(generated, True)
    q = profile(new, generated)
    if (
        not q
        or not 0.5 < q[1] / r[1] < 1.4
        or cv2.countNonZero(old & new) < 0.83 * cv2.countNonZero(old | new)
    ):
        return rejected
    if q[1] != p[1]:
        texture = weave(ref, r[0], q[1] / r[1])
        if texture is None:
            return rejected
    old = refine_outline(target, old)
    result = fit(target, old, generated, new, texture)
    if result is None:
        return rejected
    panels = {}
    for part in ("left", "right"):
        try:
            panels[part] = restore_panel(
                result, ref, old, p[0], r[0], q[1] / r[1], part
            )
        except cv2.error:
            panels[part] = None
    try:
        panels["cuffs"] = restore_cuffs(result, ref, old, reference_mask, q[1] / r[1])
    except (cv2.error, np.linalg.LinAlgError):
        panels["cuffs"] = []
    try:
        fly = restore_fly(result, ref, old, p[0], r[0], q[1] / r[1])
    except cv2.error:
        # 门襟匹配失败不能丢弃已完成的裤长和布纹校正。
        fly = None
    # 先写临时文件，保存失败时保留已追色的结果。
    tmp = Path(destination).with_suffix(".hem.png")
    try:
        Image.fromarray(result).save(tmp, compress_level=2)
        tmp.replace(destination)
    finally:
        tmp.unlink(missing_ok=True)
    return dict(
        status="applied",
        method="printed_denim_hem",
        target_box=p[0],
        generated_box=q[0],
        fly=fly,
        panels=panels,
        weave_scale=q[1] / r[1],
    )
