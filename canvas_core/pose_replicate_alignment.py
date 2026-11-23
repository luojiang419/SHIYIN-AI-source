"""同角度牛仔下装的保守原像素预对齐；不改人物及原件，不可靠时跳过。"""
from pathlib import Path
import os
import tempfile
import threading

import cv2
import numpy as np
from PIL import Image, ImageOps

_LOCK = threading.Lock()


def _read(path):
    with Image.open(path) as image:
        if image.width * image.height > 40_000_000:
            raise ValueError('image_too_large')
        return np.asarray(ImageOps.exif_transpose(image).convert('RGB')).copy()


def _mask(rgb, foreground=None):
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    mask = cv2.inRange(hsv, np.array([95, 85, 20]), np.array([135, 255, 245]))
    if foreground is not None:
        mask[~foreground] = 0
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    contour = max(contours, key=cv2.contourArea)
    x, y, w, h = cv2.boundingRect(contour)
    if w < 80 or h < 80 or cv2.contourArea(contour) < .4*w*h:
        return None
    mask[:] = 0
    cv2.drawContours(mask, [contour], -1, 255, -1)
    return mask, (x, y, w, h)


def align_denim_reference(target_path, garment_path, control_path, destination):
    with _LOCK:
        return _align_denim_reference(target_path, garment_path, control_path, destination)


def _align_denim_reference(target_path, garment_path, control_path, destination):
    target, source = _read(target_path), _read(garment_path)
    with Image.open(control_path) as image:
        depth = np.asarray(image.convert('L').resize((target.shape[1], target.shape[0]), Image.Resampling.BILINEAR))
    foreground = depth > 12
    fraction = float(np.mean(foreground))
    if not .05 < fraction < .65:
        return {'status':'skipped', 'reason':'person_depth_not_isolated'}
    ys = np.where(foreground)[0]
    top, bottom = int(ys.min()), int(ys.max())
    extent = bottom-top+1
    # 深度分割可能贴着腿部裁掉宽松裤脚；小范围外扩后仍以真实蓝色衣物限制。
    radius = max(3, round(min(target.shape[:2])*.025))
    foreground = cv2.dilate(foreground.astype('uint8'), np.ones((radius*2+1, radius*2+1), np.uint8)) > 0
    foreground[:int(top+extent*.33)] = False
    foreground[int(top+extent*.88):] = False
    left, right = _mask(source), _mask(target, foreground)
    if left is None or right is None:
        return {'status':'skipped', 'reason':'denim_region_unreliable'}
    sm, sr = left
    tm, tr = right
    sx, sy, sw, sh = sr
    tx, ty, tw, th = tr
    if sx == 0 and sy == 0 and sw == source.shape[1] and sh == source.shape[0]:
        return {'status':'skipped', 'reason':'source_region_not_isolated'}
    if not .6 < (sw/sh)/(tw/th) < 1.7 or np.mean(sm > 0) > .75:
        return {'status':'skipped', 'reason':'garment_views_incompatible'}
    mx = np.zeros((th, tw), np.float32)
    my = np.zeros_like(mx)
    valid = np.zeros((th, tw), np.uint8)
    for iy in range(th):
        py = ty+iy
        source_y = round(sy+iy/max(1, th-1)*(sh-1))
        for half in (0, 1):
            tl, tright = tx+half*tw//2, tx+(half+1)*tw//2
            sl, sright = sx+half*sw//2, sx+(half+1)*sw//2
            target_xs = np.where(tm[py, tl:tright] > 0)[0]+tl
            if not len(target_xs):
                continue
            row = source_y
            source_xs = np.where(sm[row, sl:sright] > 0)[0]+sl
            if not len(source_xs):
                options = [y for y in range(max(sy, row-300), min(sy+sh, row+301)) if np.any(sm[y, sl:sright])]
                if not options:
                    continue
                row = min(options, key=lambda y:abs(y-source_y))
                source_xs = np.where(sm[row, sl:sright] > 0)[0]+sl
            u = (target_xs-target_xs[0])/max(1, int(target_xs[-1]-target_xs[0]))
            mx[iy, target_xs-tx] = source_xs[0]+u*(source_xs[-1]-source_xs[0])
            my[iy, target_xs-tx] = row
            valid[iy, target_xs-tx] = 255
    coverage = float(np.count_nonzero(valid)/max(1, np.count_nonzero(tm)))
    if coverage < .95:
        return {'status':'skipped', 'reason':'alignment_coverage_low'}
    warped = cv2.remap(source, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    result = target.copy()
    patch = result[ty:ty+th, tx:tx+tw]
    patch[valid > 0] = warped[valid > 0]
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    cache_hit = False
    if destination.is_file():
        try:
            with Image.open(destination) as previous:
                cache_hit = previous.size == (target.shape[1], target.shape[0])
                previous.verify()
        except (OSError, ValueError):
            cache_hit = False
    if not cache_hit:
        with tempfile.NamedTemporaryFile(dir=destination.parent, suffix='.png', delete=False) as temporary:
            temp_path = Path(temporary.name)
        try:
            Image.fromarray(result).save(temp_path, format='PNG')
            os.replace(temp_path, destination)
        finally:
            temp_path.unlink(missing_ok=True)
    return {'status':'applied', 'source_box':list(sr), 'target_box':list(tr), 'coverage':round(coverage, 4),
            'aligned_pixels':int(np.count_nonzero(valid)), 'outside_garment_pixels_unchanged':True, 'cache_hit':cache_hit}
