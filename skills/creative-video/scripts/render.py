"""独立实现的连续笔迹与手势驱动数字沙画；不依赖视频生成模型。"""
from __future__ import annotations

import json
import math
from pathlib import Path
import subprocess

import cv2
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

from common import SKILL_ROOT
from media import media_tool


def fit_image(path: Path, width: int, height: int) -> np.ndarray:
    rgba = Image.open(path).convert('RGBA')
    # 成片图由图片工具按画幅生成；此处等比覆盖，绝不非等比拉伸。
    factor = max(width / rgba.width, height / rgba.height)
    rgba = rgba.resize((round(rgba.width * factor), round(rgba.height * factor)), Image.Resampling.LANCZOS)
    x, y = (rgba.width - width) // 2, (rgba.height - height) // 2
    rgba = rgba.crop((x, y, x + width, y + height))
    matte = Image.new('RGBA', (width, height), '#f5ebd7')
    matte.alpha_composite(rgba)
    return np.asarray(matte.convert('RGB'))[:, :, ::-1].copy()


def path_at(path: np.ndarray, p: float) -> np.ndarray:
    q = np.clip(p, 0, 1) * (len(path) - 1)
    index = min(len(path) - 2, int(q))
    return path[index] * (1 - q + index) + path[index + 1] * (q - index)


def sweep_path(width: int, height: int) -> np.ndarray:
    u = np.linspace(0, 1, 900, dtype=np.float32)
    # 同一条连续弯曲路径，散粒覆盖区域重叠，不按左右矩形分区。
    x = width * (.5 + .46 * np.sin(math.tau * 3.1 * u - math.pi / 2))
    y = height * (.03 + .94 * u + .035 * np.sin(math.tau * 2 * u))
    return np.column_stack([x, y]).astype(np.float32)


class Hand:
    def __init__(self, kind: str):
        spec = json.loads((SKILL_ROOT / 'assets/hands.json').read_text(encoding='utf-8'))[kind]
        self.sprite = cv2.imread(str(SKILL_ROOT / 'assets' / spec['file']), cv2.IMREAD_UNCHANGED)
        self.anchor = np.array(spec['anchor'], np.float32)
        self.wrist = np.array(spec['wrist_direction'], np.float32)

    def stamp(self, frame: np.ndarray, tip: np.ndarray, opacity: float = 1):
        h, w = frame.shape[:2]
        edge = int(np.argmin([tip[0], w - tip[0], tip[1], h - tip[1]]))
        direction = np.array([[-1, 0], [1, 0], [0, -1], [0, 1]][edge], np.float32)
        angle = math.atan2(direction[1], direction[0]) - math.atan2(self.wrist[1], self.wrist[0])
        scale = h * .82 / self.sprite.shape[0]
        c, s = math.cos(angle) * scale, math.sin(angle) * scale
        rotation = np.array([[c, -s], [s, c]], np.float32)
        matrix = np.column_stack([rotation, tip - rotation @ self.anchor]).astype(np.float32)
        sh, sw = self.sprite.shape[:2]
        corners = np.array([[0, 0], [sw, 0], [sw, sh], [0, sh]], np.float32) @ rotation.T + matrix[:, 2]
        lo = np.maximum(0, np.floor(corners.min(axis=0)).astype(int))
        hi = np.minimum([w, h], np.ceil(corners.max(axis=0)).astype(int))
        if np.any(hi <= lo):
            return
        matrix[:, 2] -= lo
        hand = cv2.warpAffine(self.sprite, matrix, tuple((hi - lo).tolist()), flags=cv2.INTER_LINEAR)
        alpha = hand[:, :, 3:4].astype(np.float32) / 255 * opacity
        roi = frame[lo[1]:hi[1], lo[0]:hi[0]]
        roi[:] = np.clip(roi * (1 - alpha) + hand[:, :, :3] * alpha, 0, 255).astype(np.uint8)


class SandRenderer:
    def __init__(self, target: np.ndarray, seed: int = 0):
        self.target = target
        self.h, self.w = target.shape[:2]
        self.path = sweep_path(self.w, self.h)
        self.hand = Hand('pour')
        self.finger = Hand('finger')
        self.palm = Hand('palm')
        rng = np.random.default_rng(seed)
        step = max(2, round(self.w / 340))
        yy, xx = np.mgrid[0:self.h:step, 0:self.w:step]
        points = np.column_stack([xx.ravel(), yy.ravel()]).astype(np.float32)
        points += rng.uniform(-step * .42, step * .42, points.shape)
        colors = target[np.clip(points[:, 1].astype(int), 0, self.h - 1), np.clip(points[:, 0].astype(int), 0, self.w - 1)].astype(float)
        darkness = np.clip(1 - colors.mean(axis=1) / 255, 0, 1)
        # 保留浅色背景少量散沙；暗部由更高的沙密度塑形。
        keep = rng.random(len(points)) < np.clip(.05 + darkness * 1.75, 0, 1)
        self.points = points[keep]
        self.darkness = darkness[keep]
        sites = self.path[::3]
        distance, near = cKDTree(sites).query(self.points, k=24)
        radius = max(self.w * .16, 40)
        dose = np.exp(-.5 * (distance / (radius * .40)) ** 2) * np.maximum(0, 1 - (distance / radius) ** 2) ** 2
        dose[dose.sum(axis=1) < 1e-15, 0] = 1
        cdf = np.cumsum(dose, axis=1)
        choice = np.minimum((cdf < rng.random(len(self.points))[:, None] * cdf[:, -1:]).sum(axis=1), 23)
        owner = near[np.arange(len(self.points)), choice]
        self.births = owner / (len(sites) - 1)
        self.origins = sites[owner] - [0, self.h * .065]
        self.random = rng.random(len(self.points))
        self.wind_delay = rng.uniform(0, .22, len(self.points))
        self.wind_phase = rng.uniform(0, math.tau, len(self.points))
        finger_distance, finger_near = cKDTree(self.path).query(self.points)
        self.finger_time = finger_near / (len(self.path) - 1)
        tangent = self.path[np.minimum(finger_near + 1, len(self.path) - 1)] - self.path[np.maximum(finger_near - 1, 0)]
        tangent /= np.maximum(1e-4, np.linalg.norm(tangent, axis=1))[:, None]
        normal = np.column_stack([-tangent[:, 1], tangent[:, 0]])
        delta = self.points - self.path[finger_near]
        side = np.sign((delta * normal).sum(axis=1))
        groove = max(2, self.w * .004)
        amount = np.maximum(0, groove - finger_distance)
        self.finger_push = normal * (side * amount)[:, None]
        self.color = np.column_stack([45 + 70 * (1 - self.darkness), 65 + 85 * (1 - self.darkness), 92 + 100 * (1 - self.darkness)]).astype(np.uint8)
        y = np.linspace(-1, 1, self.h)[:, None]
        x = np.linspace(-1, 1, self.w)[None, :]
        light = 1 - .10 * (x * x + y * y)
        self.background = np.clip(np.array([178, 210, 234])[None, None] * light[:, :, None], 0, 255).astype(np.uint8)

    def frame(self, progress: float, show_hands: bool = True, emit: bool = True, wind_progress: float | None = None) -> np.ndarray:
        frame = self.background.copy()
        p = float(np.clip(progress, 0, 1))
        pour = np.clip((p - .035) / .54, 0, 1)
        if not emit or p < .035 or (wind_progress is None and p > .975) or (wind_progress is not None and wind_progress >= 1):
            return frame
        release = self.births * .54 + .035
        age = p - release
        visible = age >= 0
        points = self.points.copy()
        flight = np.clip(age / .025, 0, 1)
        points = self.origins * (1 - flight[:, None]) + points * flight[:, None]
        # 指划真实移动附近的已落沙粒，留下亮沟及两侧沙脊。
        if p > .58:
            f = np.clip((p - .58) / .13, 0, 1)
            crossed = self.finger_time <= f
            points[crossed] += self.finger_push[crossed]
        if p > .71:
            f = np.clip((p - .71) / .06, 0, 1)
            swept = (points[:, 1] > self.h * .965) & (points[:, 0] < self.w * f)
            points[swept, 1] += self.h * .05
        # 风必须把旧沙吹到画外，最后保留真实空台。
        wind = float(wind_progress) if wind_progress is not None else max(0, (p - .83) / .145)
        if wind > 0:
            flight_time = np.clip((wind - self.wind_delay) / (1 - self.wind_delay), 0, 1)
            points[:, 0] += flight_time ** 1.3 * self.w * (1.6 + .8 * self.random)
            points[:, 1] -= flight_time ** 1.2 * self.h * (.10 + .22 * self.random)
            points[:, 0] += np.sin(flight_time * 7 + self.wind_phase) * self.w * .025 * flight_time * (1 - flight_time)
            points[:, 1] += np.cos(flight_time * 9 + self.wind_phase) * self.h * .04 * flight_time * (1 - flight_time)
        xy = points.astype(int)
        good = visible & (xy[:, 0] >= 0) & (xy[:, 0] < self.w) & (xy[:, 1] >= 0) & (xy[:, 1] < self.h)
        frame[xy[good, 1], xy[good, 0]] = self.color[good]
        # 粗细不同的离散颗粒，无矩形遮罩显露边缘。
        extra = good & (self.darkness > .18)
        for dx, dy in [(1, 0), (0, 1)]:
            q = xy[extra] + [dx, dy]
            valid = (q[:, 0] < self.w) & (q[:, 1] < self.h)
            frame[q[valid, 1], q[valid, 0]] = self.color[extra][valid]
        if show_hands:
            self.stamp_hands(frame, p)
        return frame

    def stamp_hands(self, frame: np.ndarray, p: float, opacity: float = 1):
        pour = np.clip((p - .035) / .54, 0, 1)
        if .035 <= p < .59:
            tip = path_at(self.path, pour) - [0, self.h * .065]
            self.hand.stamp(frame, tip, opacity)
        elif .59 <= p < .71:
            self.finger.stamp(frame, path_at(self.path, (p - .59) / .12), opacity)
        elif .71 <= p < .77:
            self.palm.stamp(frame, np.array([self.w * ((p - .71) / .06), self.h * .96]), opacity)


class SandTimeline:
    """共同灯箱上的交叠沙层；动作时钟跨名义镜头边界连续、单调。"""
    def __init__(self, images: list[Path], durations: list[float], width: int, height: int, transition_seconds: float = 1.6):
        self.images, self.durations = images, durations
        self.w, self.h = width, height
        self.starts = np.r_[0., np.cumsum(durations)[:-1]]
        self.overlaps = [min(transition_seconds, .45 * durations[i], .45 * durations[i + 1]) for i in range(len(images) - 1)]
        self.leads = [0.] + [value * .875 for value in self.overlaps]
        self.cache = {}

    def action_time(self, scene: int, local: float) -> float:
        lead = self.leads[scene]
        if local < 0:
            return max(0., local + lead)
        catchup = min(3.6, self.durations[scene] * .72)
        u = float(np.clip(local / catchup, 0, 1))
        ease = u * u * (3 - 2 * u)
        return local + lead * (1 - ease)

    def layers(self, seconds: float) -> list[dict]:
        layers = []
        for i, start in enumerate(self.starts):
            local = seconds - start
            entry = start - self.leads[i]
            next_lead = self.leads[i + 1] if i + 1 < len(self.images) else 0.
            exit_start = start + self.durations[i] - next_lead
            exit_end = exit_start + self.overlaps[i] if i < len(self.overlaps) else start + self.durations[i]
            if seconds < entry or seconds >= exit_end:
                continue
            if i:
                u = float(np.clip((seconds - entry) / self.overlaps[i - 1], 0, 1))
                opacity = u * u * (3 - 2 * u)
            else:
                opacity = 1.
            action = self.action_time(i, local)
            span = self.durations[i] - next_lead if i < len(self.overlaps) else self.durations[i] - min(.8, .12 * self.durations[i])
            wind = max(0., (seconds - exit_start) / self.overlaps[i]) if i < len(self.overlaps) else 0.
            layers.append({'scene': i, 'action_time': action, 'progress': min(.8, .8 * action / span), 'opacity': opacity, 'wind': wind})
        return layers

    def renderer(self, scene: int):
        if scene not in self.cache:
            self.cache[scene] = SandRenderer(fit_image(self.images[scene], self.w, self.h), scene)
        return self.cache[scene]

    def frame(self, seconds: float, show_hands: bool = True) -> np.ndarray:
        layers = self.layers(seconds)
        active = {layer['scene'] for layer in layers}
        for stale in list(self.cache):
            if stale not in active:
                del self.cache[stale]
        background = self.renderer(layers[0]['scene'] if layers else len(self.images) - 1).background
        optical_depth = np.zeros_like(background, dtype=np.float32)
        for layer in layers:
            renderer = self.renderer(layer['scene'])
            pixels = renderer.frame(layer['progress'], show_hands=False, wind_progress=layer['wind'])
            depth = np.maximum(0, np.log((background.astype(np.float32) + 1) / (pixels.astype(np.float32) + 1)))
            optical_depth += depth * layer['opacity']
        frame = np.clip((background.astype(np.float32) + 1) * np.exp(-optical_depth) - 1, 0, 255).astype(np.uint8)
        if show_hands:
            for layer in layers:
                if layer['wind'] <= 0:
                    self.renderer(layer['scene']).stamp_hands(frame, layer['progress'], layer['opacity'])
        return frame


class WhiteboardRenderer:
    def __init__(self, target: np.ndarray, seed: int = 0):
        self.target = target
        self.h, self.w = target.shape[:2]
        gray = cv2.cvtColor(target, cv2.COLOR_BGR2GRAY)
        edge = cv2.Canny(gray, 65, 150)
        contours, _ = cv2.findContours(edge, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
        contours = sorted((c[:, 0].astype(np.float32) for c in contours if len(c) >= 10), key=lambda p: (round(p[:, 1].mean() / max(1, self.h / 5)), p[:, 0].mean()))
        self.strokes = [c[::max(1, len(c) // 250)] for c in contours[:450]]
        if not self.strokes:
            self.strokes = [sweep_path(self.w, self.h)]
        self.lengths = np.cumsum([len(c) for c in self.strokes])
        self.hand = Hand('finger')
        self.paper = np.full_like(target, [215, 235, 245])
        self.sweep = sweep_path(self.w, self.h)
        yy, xx = np.mgrid[:self.h, :self.w]
        pts = np.column_stack([xx.ravel(), yy.ravel()])
        distance, nearest = cKDTree(self.sweep[::3]).query(pts)
        # 颜色沿圆形刷头逐步填入，时间场带有机起伏。
        self.arrival = (nearest / (len(self.sweep[::3]) - 1) * .82 + distance / max(self.w, self.h) * .18).reshape(self.h, self.w)

    def frame(self, progress: float, show_hands: bool = True, emit: bool = True) -> np.ndarray:
        p = float(np.clip(progress, 0, 1))
        if not emit or p < .025:
            return self.paper.copy()
        frame = self.paper.copy()
        count = int(np.clip((p - .025) / .51, 0, 1) * self.lengths[-1])
        remaining, tip = count, self.strokes[0][0]
        for stroke in self.strokes:
            take = min(remaining, len(stroke))
            if take > 1:
                part = stroke[:take].astype(np.int32)
                cv2.polylines(frame, [part], False, (59, 64, 71), max(1, round(self.w / 700)), cv2.LINE_AA)
                tip = stroke[take - 1]
            remaining -= take
            if remaining <= 0:
                break
        if p >= .54:
            color = np.clip((p - .54) / .25, 0, 1)
            alpha = np.clip((color - self.arrival) / .035, 0, 1).astype(np.float32)[:, :, None]
            frame = np.clip(frame * (1 - alpha) + self.target * alpha, 0, 255).astype(np.uint8)
            tip = path_at(self.sweep, color)
        if show_hands and .025 <= p < .79:
            self.hand.stamp(frame, tip)
        if p > .87:
            fade = np.clip((p - .87) / .105, 0, 1)
            frame = np.clip(frame * (1 - fade) + self.paper * fade, 0, 255).astype(np.uint8)
        return frame


def render_clip(image: Path, output: Path, style: str, seconds: float, width: int, height: int, fps: int = 24,
                seed: int = 0, show_hands: bool = True, progress_end: float = 1.0,
                timeline: SandTimeline | None = None, scene_index: int = 0) -> None:
    renderer = None
    if timeline is None:
        target = fit_image(image, width, height)
        renderer = SandRenderer(target, seed) if style == 'sand' else WhiteboardRenderer(target, seed)
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = output.with_name(output.stem + '.partial.mp4')
    command = [media_tool('ffmpeg'), '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{width}x{height}',
               '-r', str(fps), '-i', '-', '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p',
               '-movflags', '+faststart', str(temp)]
    count = max(1, round(seconds * fps))
    with subprocess.Popen(command, stdin=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            for index in range(count):
                if timeline is not None:
                    frame = timeline.frame((round(timeline.starts[scene_index] * fps) + index) / fps, show_hands)
                else:
                    frame = renderer.frame(index / max(1, count - 1) * progress_end, show_hands=show_hands)
                proc.stdin.write(frame.tobytes())
            proc.stdin.close()
            error = proc.stderr.read()
            if proc.wait():
                raise RuntimeError('片段编码失败：' + error.decode(errors='replace')[-1000:])
        except BaseException:
            proc.kill()
            proc.wait()
            temp.unlink(missing_ok=True)
            raise
    temp.replace(output)
