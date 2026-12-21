"""双图深度复刻的裤装校正，兼容已验收的高分辨率波点牛仔裤。"""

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


def leg_edges(m):
    x, y, w, h = cv2.boundingRect(m)
    a, b = round(0.42 * h) + y, round(0.91 * h) + y
    rows = np.arange(len(m))
    data = []
    for row in range(a, b):
        seg = np.flatnonzero(np.diff(np.r_[False, m[row] > 0, False])).reshape(-1, 2)
        wide = [(lo, hi - 1) for lo, hi in seg if hi - lo > 0.13 * w]
        if len(wide) >= 2:
            left, inside = wide[0]
            inner = wide[1][0]
            right = seg[-1, 1] - 1
            if (
                inside < x + w * 0.62
                and inner < x + w * 0.69
                and right - inner > 0.27 * w
                and inside - left > 0.27 * w
            ):
                data.append([row, left, inside, inner, right])
    if len(data) < 0.34 * h:
        return
    indices, *edges = np.asarray(data).T
    lines = []
    for i, v in enumerate(edges):
        f = np.interp(rows, indices, v).astype(np.float32)
        k = max(7, int(0.025 * h))
        # 忽略白点切出的缺口，平滑两条侧边
        op = cv2.MORPH_OPEN if i in (0, 2) else cv2.MORPH_CLOSE
        f = cv2.morphologyEx(f[:, None], op, np.ones((k, 1), np.uint8))
        f = cv2.GaussianBlur(f, (1, 0), h * 0.012).ravel()
        lines.append(f)
    return lines


def bridge_dots(target, m, hems):
    m = m.copy()
    for a, b, line in hems:
        # 额外读取两侧，防止闭运算在裁切边缘延伸到背景。
        pad = min(52, a, m.shape[1] - b)
        a, b = a - pad, b + pad
        line = np.pad(line, pad, mode="edge")
        top = max(0, int(line.min()) - 110)
        end = min(len(m), int(line.max()) + 25)
        roi = np.s_[top:end, a:b]
        rgb = target[roi]
        strip = m[roi].copy()
        closed = cv2.morphologyEx(strip, cv2.MORPH_CLOSE, np.ones((1, 77), np.uint8))
        yy = np.arange(top, end)[:, None]
        red = rgb[:, :, 0].astype(np.int16) - rgb[:, :, 2]
        bottom = len(strip) - 1 - strip[::-1].argmax(0) + top
        expected = cv2.morphologyEx(
            bottom[None, :].astype(np.float32),
            cv2.MORPH_CLOSE,
            np.ones((1, 75), np.uint8),
        )[0]
        expected = cv2.morphologyEx(
            expected[None, :], cv2.MORPH_OPEN, np.ones((1, 21), np.uint8)
        )[0]
        expected = cv2.GaussianBlur(expected[None, :], (17, 1), 3)[0]
        white = (rgb[:, :, 1] > 207) & (red < 20)
        fill = (closed > 0) & (yy <= expected) & white
        strip[fill] = 255
        # 去掉小腿与白背景交界处误识别的窄竖线。
        opened = cv2.morphologyEx(strip, cv2.MORPH_OPEN, np.ones((1, 13), np.uint8))
        strip[(yy > line - 34) & (opened == 0)] = 0
        strip[(yy > expected + 1) & (yy > line - 6)] = 0
        m[roi][:, 45:-45] = strip[:, 45:-45]
    return m


def join_weight(base, donor, t, mask, right):
    # 在印花间选取过渡路径，避免两个来源的白点交叠。
    rows = min(len(t), round(len(t) * 0.16))
    dots = ((base[:rows, :, 0] > 175) | (donor[:rows, :, 0] > 175)).astype(np.uint8)
    dots = cv2.dilate(dots, np.ones((15, 15), np.uint8))
    delta = np.abs(base[:rows].astype(np.float32) - donor[:rows]).mean(2)
    cost = (np.minimum(delta, 60) / 20 + 30 * dots) * mask[:rows] + np.abs(
        t[:rows] - 0.078
    ) * 42
    cost[t[:rows] < (0.103 if right else 0.035)] += 1000
    total = cost[:, 0]
    back = np.zeros_like(cost, dtype=np.int8)
    for x in range(1, cost.shape[1]):
        pad = np.pad(total, 1, constant_values=np.inf)
        prev = np.stack((pad[:-2] + 0.12, total, pad[2:] + 0.12))
        back[:, x] = np.argmin(prev, axis=0) - 1
        total = cost[:, x] + prev.min(0)
    path = np.zeros(cost.shape[1], np.int32)
    path[-1] = total.argmin()
    for x in range(len(path) - 1, 0, -1):
        path[x - 1] = path[x] + back[path[x], x]
    return np.clip(
        0.5 + (np.arange(len(t), dtype=np.float32)[:, None] - path) / 19, 0, 1
    ).astype(np.float32)


def fabric_tone(img, cloth):
    # 将印花、肤色、背景排除在局部颜色估计之外。
    mask = (cloth & (img[:, :, 2].astype(np.int16) - img[:, :, 0] > 25)).astype(
        np.float32
    )

    def smooth(data):
        low = cv2.resize(data, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
        return cv2.resize(
            cv2.GaussianBlur(low, (0, 0), 5),
            img.shape[1::-1],
            interpolation=cv2.INTER_LINEAR,
        )

    support = smooth(mask)
    return smooth(img * mask[:, :, None]) / np.maximum(
        0.02, support[:, :, None]
    ), support


def match_leg_tone(base, donor, cloth, usable, weight, grain):
    # 宽带过渡只作用于明暗和色调。保留窄路径上的印花及实际车缝。
    rows = round(0.33 * len(weight))
    area = cloth[:rows]
    a, sa = fabric_tone(base[:rows], area)
    b, sb = fabric_tone(donor[:rows], area & (usable[:rows] > 0.8))
    w = weight[:rows]
    low = cv2.resize(w, None, fx=0.125, fy=0.125, interpolation=cv2.INTER_AREA)
    gradual = cv2.resize(cv2.GaussianBlur(low, (0, 0), 9), w.shape[::-1])
    strength = np.clip(np.minimum(sa, sb) * 5, 0, 1)
    strength *= np.minimum(
        1, np.minimum(np.arange(rows), np.arange(rows)[::-1])[:, None] / 45
    )
    color = (b - a).clip(-70, 70) * ((gradual - w) * strength)[:, :, None]

    # 让原有斜纹延续穿过交界，再平滑切换为商品图上对应位置的原始织纹。
    def detail(rgb):
        lum = cv2.cvtColor(rgb[:rows], cv2.COLOR_RGB2GRAY).astype(np.float32)
        return lum - cv2.GaussianBlur(lum, (0, 0), 1.6)

    def safe(rgb):
        blue = cv2.inRange(
            cv2.cvtColor(rgb[:rows], cv2.COLOR_RGB2HSV), (94, 43, 35), (129, 255, 255)
        )
        return cv2.GaussianBlur(
            cv2.erode(blue, np.ones((9, 9), np.uint8)), (0, 0), 2
        ) / np.float32(255)

    mix = np.clip((np.arange(rows, dtype=np.float32)[:, None] / rows - 0.5) * 2, 0, 1)
    mix = mix * mix * (3 - 2 * mix)
    if grain is None:
        return color
    carry = w * (1 - mix) * safe(donor) * usable[:rows]
    return color + ((grain[:rows] - detail(donor)) * carry)[:, :, None]


def soften_crotch(result, m, generated, new):
    """从两腿间的连续背景定位裆点，仅压低叠加阴影的反差。"""
    x, y, w, h = cv2.boundingRect(m)
    if min(w, h) < 300:
        return
    # 由下向上跟踪两腿之间的空隙，排除布面孤立白点。
    center = None
    for row in range(y + round(0.55 * h), y + round(0.29 * h), -1):
        seg = np.flatnonzero(
            np.diff(np.r_[False, m[row, x : x + w] > 0, False])
        ).reshape(-1, 2)
        wide = [(a, b) for a, b in seg if b - a > 0.13 * w]
        if len(wide) < 2:
            break
        left, right = wide[0][1], wide[1][0]
        if not 0.29 * w < left < right < 0.72 * w or right - left > 0.19 * w:
            return
        center = x + (left + right) // 2
        tip = row
    if center is None or not 0.32 * h < tip - y < 0.49 * h or right - left > 0.035 * w:
        return
    r = round(0.13 * w)
    if tip < r or tip + 2 * r > len(m):
        return
    roi = np.s_[tip - r : tip + 2 * r, center - r : center + r]
    img = result[roi]
    yy, xx = np.indices(img.shape[:2], np.float32)
    yy = (yy - r) / r
    xx = (xx - r) / r

    def smooth(v):
        v = np.clip(v, 0, 1)
        return v * v * (3 - 2 * v)

    focus = (
        smooth((1 - np.abs(xx - 0.2 * np.maximum(yy, 0))) / 0.63)
        * smooth((yy + 0.9) / 0.68)
        * smooth((1.91 - yy) / 1.15)
    )
    focus *= smooth((1 - np.abs(xx)) / 0.32)
    valid = m[roi] > 0
    field = cv2.GaussianBlur(img, (0, 0), 2.2).astype(np.float32)
    cloth = (
        valid
        & (field[:, :, 2] - field[:, :, 0] > 38)
        & (field[:, :, 1] > 108)
        & (field[:, :, 1] < 180)
    )
    if cloth.sum() < 0.08 * valid.size:
        return
    target = np.median(field[cloth], axis=0)
    if (
        np.count_nonzero(valid & (focus > 0.8) & (field[:, :, 1] < target[1] * 0.58))
        < 0.008 * r * r
    ):
        return
    # 只在生成图布面可靠的内侧恢复被阴影截断的波点。
    source = generated[roi]

    safe = cv2.distanceTransform(
        new[roi] & (source[:, :, 1] < 222).astype(np.uint8), cv2.DIST_L2, 5
    )
    clean = cv2.GaussianBlur(source, (0, 0), 1.8).astype(np.float32)
    delta = target - field
    shade = np.clip((target[1] - field[:, :, 1] - 3) / 24, 0, 1)
    fixed = field + 0.69 * shade[:, :, None] * delta
    restore = smooth((clean[:, :, 1] - field[:, :, 1] - 18) / 38) * smooth(
        (210 - clean[:, :, 1]) / 25
    )
    restore *= smooth((clean[:, :, 0] - clean[:, :, 2] + 50) / 30)
    restore *= (
        smooth((safe - 5) / 9)
        * smooth((0.63 - yy) / 0.25)
        * smooth((0.63 - np.abs(xx)) / 0.2)
    )
    fixed += (clean - fixed) * restore[:, :, None]
    strength = (
        focus
        * valid
        * (field[:, :, 2] > field[:, :, 0])
        * smooth((210 - field[:, :, 1]) / 65)
    )
    img[:] = (
        np.clip(img + (fixed - field) * strength[:, :, None], 0, 255)
        .round()
        .astype(np.uint8)
    )
    return [int(center), int(tip), r]


def balance_weave(result, mask):
    """仅对蓝色布面的亮度高频做限幅均衡，保留印花、肤色和轮廓。"""
    x, y, w, h = cv2.boundingRect(mask)
    if not w or not h:
        return
    roi = np.s_[y : y + h, x : x + w]
    rgb = result[roi]
    m = mask[roi]
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    high = gray - cv2.GaussianBlur(gray, (0, 0), 1.25)
    blue = cv2.inRange(
        cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV), (94, 45, 35), (129, 255, 255)
    )
    cloth = cv2.erode(blue & m, np.ones((9, 9), np.uint8)).astype(np.float32) / 255

    def mean(a):
        return cv2.boxFilter(a, -1, (49, 49))

    area = mean(cloth)
    rms = np.sqrt(np.maximum(1, mean(high**2 * cloth) / np.maximum(area, 0.01)))
    # 同款原片映射后平坦布面的典型亮度残差约为 17 灰阶。
    gain = cv2.GaussianBlur(np.clip(17 / rms, 0.54, 2.2) - 1, (0, 0), 5)
    fade = (
        cv2.GaussianBlur(cloth, (0, 0), 2) * np.clip(area * 4, 0, 1) * ((blue & m) > 0)
    )
    adjusted = (high * gain * fade).round().clip(-30, 30).astype(np.int16)
    rgb[:] = np.clip(rgb.astype(np.int16) + adjusted[:, :, None], 0, 255).astype(
        np.uint8
    )


def replace_legs(result, ref, m, cm, target, grain=None):
    """按两腿独立的内外边线和脚口曲线连续映射商品布面，避免生成缝和商品缝叠加。"""
    if not m.any() or not cm.any():
        return None
    dst, src = leg_edges(m), leg_edges(cm)
    hems, cuffs = cuff_lines(m), cuff_lines(cm)
    if dst is None or src is None or len(hems) != 2 or len(cuffs) != 2:
        return None
    x, y, w, h = cv2.boundingRect(m)
    _, ry, _, rh = cv2.boundingRect(cm)
    start = round(y + h * 0.43)
    source_start = round(ry + rh * 0.414)
    out = result.copy()
    original = m
    m = bridge_dots(target, m, hems)
    removed = (original > 0) & (m == 0)
    out[removed] = target[removed]
    mapped = []
    for i in range(2):
        dl, dr = dst[2 * i : 2 * i + 2]
        sl, sr = src[2 * i : 2 * i + 2]
        a, b, foot = hems[i]
        _, _, shoe = cuffs[i]
        x0, x1 = (
            max(x, round(dl[start:].min()) - 30),
            min(x + w, round(dr[start:].max()) + 31),
        )
        if x1 <= x0 or np.min(sr - sl) < 40 or np.min(dr - dl) < 40:
            return None
        roi = np.s_[start : y + h, x0:x1]
        yy, xx = np.indices(m[roi].shape, np.float32)
        yy += start
        xx += x0
        left = dl[start : y + h, None]
        right = dr[start : y + h, None]
        u = (xx - left) / (right - left)
        bound = np.interp(xx, np.arange(a, b), foot).astype(np.float32)
        src_bound = np.interp(u, np.linspace(0, 1, len(shoe)), shoe).astype(np.float32)
        t = (yy - start) / (bound - start)
        my = source_start + (src_bound - source_start - 6) * t
        indices = np.arange(len(cm))
        lo = np.interp(my, indices, sl).astype(np.float32)
        hi = np.interp(my, indices, sr).astype(np.float32)
        mx = lo + u * (hi - lo)
        mx += (
            np.clip((0.08 - u) / 0.08, 0, 1) * 12
            - np.clip((u - 0.92) / 0.08, 0, 1) * 15
        )
        mx = np.clip(mx, lo + 10, hi - 10)
        my = np.minimum(my, src_bound - 5)
        donor = cv2.remap(ref, mx, my, cv2.INTER_CUBIC)
        valid = cv2.remap(cm, mx, my, cv2.INTER_NEAREST)
        # 禁止把商品图中裤腿外的背景或肤色引入成片，保留跨缝的白色印花。
        light = cv2.GaussianBlur(donor, (9, 9), 2)
        white = (light[:, :, 1] > 207) & (
            light[:, :, 0].astype(np.int16) - light[:, :, 2] < 24
        )
        dots = cv2.dilate(white.astype(np.uint8), np.ones((11, 11), np.uint8))
        usable = (
            cv2.GaussianBlur(valid | (dots * 255), (11, 11), 2).astype(np.float32) / 255
        )
        near = np.clip(cv2.distanceTransform(m[roi], cv2.DIST_L2, 5) / 4, 0, 1)
        weight = join_weight(out[roi], donor, t, m[roi] > 0, i)
        leg = (m[roi] > 0) & (u >= -0.06) & (u <= 1.06)
        tone = match_leg_tone(
            out[roi],
            donor,
            leg,
            usable,
            weight,
            None if grain is None else grain[start - y :, x0 - x : x1 - x],
        )
        weight *= np.where(
            t < 0.15, np.clip((near - 0.5) * 2, 0, 1), np.minimum(1, near * 3)
        )
        weight *= leg * usable
        blend = out[roi].astype(np.float32)
        blend += (donor - blend) * weight[:, :, None]
        strip = blend[: len(tone)]
        protect = (
            np.clip((204 - strip[:, :, 0]) / 50, 0, 1)
            * leg[: len(tone)]
            * near[: len(tone)]
        )
        strip += tone * protect[:, :, None]
        out[roi] = np.clip(blend, 0, 255).round().astype("uint8")
        count = int(np.count_nonzero(weight))
        if (
            count < 0.065 * w * h
            or np.count_nonzero(
                (valid == 0) & (t > 0.2) & (u >= 0) & (u <= 1) & (m[roi] > 0)
            )
            > 0.025 * count
        ):
            return None
        mapped.append(
            dict(
                side=("left", "right")[i],
                pixels=count,
                source_start=source_start,
                full_weight=int(np.count_nonzero(weight == 1)),
            )
        )
    result[:] = out
    return mapped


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


def fit(target, old, generated, new, texture, *, grain=None):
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
    if grain is None:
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
        outcome = _lock_printed_denim(source, pose, garment, destination)
        if outcome["status"] != "skipped":
            return outcome
        from canvas_core.pose_replicate_pants import lock_pants
        return lock_pants(source, pose, garment, destination)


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
    from canvas_core.fabric_enhancement import quilt_denim_weave

    _, _, width, height = cv2.boundingRect(old)
    grain = quilt_denim_weave(texture, height, width) * 1.28
    result = fit(target, old, generated, new, texture, grain=grain)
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
        panels["legs"] = replace_legs(result, ref, old, reference_mask, target, grain)
    except (cv2.error, np.linalg.LinAlgError):
        panels["legs"] = None
    try:
        panels["cuffs"] = (
            []
            if panels["legs"]
            else restore_cuffs(result, ref, old, reference_mask, q[1] / r[1])
        )
    except (cv2.error, np.linalg.LinAlgError):
        panels["cuffs"] = []
    try:
        fly = restore_fly(result, ref, old, p[0], r[0], q[1] / r[1])
    except cv2.error:
        # 门襟匹配失败不能丢弃已完成的裤长和布纹校正。
        fly = None
    if panels["legs"]:
        balance_weave(result, old)
        panels["crotch"] = soften_crotch(result, old, generated, new)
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
