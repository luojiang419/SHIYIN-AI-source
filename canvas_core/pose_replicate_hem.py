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
        distance, labels = cv2.distanceTransformWithLabels(
            255 - valid, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        # 手腕外侧的狭窄裤片可能与主体隔开，按远离有效布面的面积判断。
        far = missing & (distance > 0.045 * bw)
        if far.sum() > 0.001 * cv2.countNonZero(old):
            return
        patch[missing] = patch[valid > 0][labels[missing] - 1]
    grain = np.tile(texture, (bh // len(texture) + 1, bw // texture.shape[1] + 1))[
        :bh, :bw
    ]
    strength = np.clip((236 - patch[:, :, 0].astype(np.float32)) / 65, 0, 1)
    colored = np.clip(patch + (grain * strength)[:, :, None], 0, 255).astype(np.uint8)
    result = target.copy()
    cv2.copyTo(colored, old[roi], result[roi])
    return result


def restore_fly(result, garment, old, target_box, reference_box, scale):
    """用同款门襟原片恢复针脚。白点布局和门襟结构必须能同时配准。"""
    x, y, w, h = target_box
    rx, ry, rw, rh = reference_box
    # 参考腰头中部至门襟回针下方，留出过渡边。
    donor = garment[
        ry + round(0.04 * rh) : ry + round(0.29 * rh),
        rx + round(0.38 * rw) : rx + round(0.62 * rw),
    ]
    blue = cv2.inRange(
        cv2.cvtColor(donor, cv2.COLOR_RGB2HSV), (94, 45, 35), (129, 255, 255)
    )
    if blue.mean() < 185:
        return
    region = result[y : y + round(0.38 * h), x + round(0.26 * w) : x + round(0.72 * w)]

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
    left = x + round(0.26 * w) + dx
    top = y + dy
    roi = np.s_[top : top + ph, left : left + pw]
    local = result[roi]
    if local.shape != patch.shape or np.mean(old[roi] > 0) < 0.96:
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
    r = profile(mask(ref, True), ref)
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
    result = fit(target, old, generated, new, texture)
    if result is None:
        return rejected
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
        weave_scale=q[1] / r[1],
    )
