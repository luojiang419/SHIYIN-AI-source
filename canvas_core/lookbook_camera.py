"""Lookbook 真实机位契约；规划数字只用于拦截平拍退化，成片仍须看图验收。"""
from __future__ import annotations

import math


CAMERA_GEOMETRY_RULES = """机位必须可执行：每格camera给出数字lens_mm、distance_m（距强调的前景平面）、height_m（距地面）、pitch_deg（正仰负俯，-90至90）和roll_deg（照片内部横滚，-45至45）。
visible_geometry与perspective_effect描述实际可见的近远尺度、上下平面、汇聚或压缩证据，不写泛泛形容词。相机高度结合人物姿态与瞄准部位解释；侧背、坐蹲或换表情不自动代表视点变化。
本次以用户目标和摄影策略为设计依据，不套默认25度门槛或固定高低机位比例。需要强冲击时先构思能独立成立的主视觉，再由可见画面反推距离、光轴和焦距；不能写满“强烈”却只拍常规中景。需要安静时尊重克制的空间观看。保持身份、版型和场景事实，拼图分隔线端正。"""


CAMERA_DESIGN_RULES = """摄影机位独立审核（默认大胆时尚，用户明确的摄影限制优先）：
先设计本组最抓眼的主视觉，再安排与它形成强弱对照的照片。生活化情绪不等于生活照机位；笑、坐、蹲、回头、换背景或拍手部不能代替相机视点变化。
每格camera给出数值lens_mm、distance_m、height_m、pitch_deg、roll_deg：height_m是相机距地面的高度；pitch_deg正值向上仰、负值向下俯，范围-90至90；roll_deg为照片内部横滚，范围-45至45。相机高度必须结合人物姿态与瞄准部位解释，蹲着的人从胸口高度平拍仍是平拍。
perspective_effect和visible_geometry必须描述实际可见证据：哪个身体/衣物/建筑平面最靠近相机、哪个退向远处，近远尺度如何变化、地面或上方结构露出多少。写“有张力、低机位、电影感”不算证据。广角若仍在远处平拍，不算透视变化。
四格及以上的大胆系列，规划至少向上取整的一半格有明确空间视点突破：绝对俯仰至少25度，或28mm及以下且距被强调前景不超过1.2米的近距透视；其中至少向上取整的三分之一格须有真实强俯仰。规划须留足执行余量，不能只安排三格然后其中一格被拍平就整组失效。镜头次序、具体方法由本次概念决定，不必每种都拍。横滚、侧背、普通特写、笑容或坐蹲本身不抵扣此项。
相邻格改变相机观看的空间关系，不把一个低位或一种反射连拍多次。普通橱窗中的正面反射、压平的服装局部不能因为写了24mm就冒充近距透视；前景与后景必须处于不同深度。整组不要让玻璃反射、门洞站姿或胸口裁切占去多个主视觉位置。
至少形成两种不同的相机空间关系（例如向上/向下观看，或近距扩张/后退压缩），避免所有突破都用同一种低位复制；其他格可以克制，让主视觉突出。不要用鱼眼、荷兰角或运动涂抹填满每格。
每个大胆主视觉须能独立吸引注意：身体与服装有明确形体和受力，前后层次或大胆裁切服务主角，不让路面、鞋底、手掌抢走商品。身份、版型与地点事实不变，摄影机可以真正移动。
以上是规划的最低反平拍检查，不是审美合格证明。先并排检查真实画面，再输出方案；不要虚报角度来过关。用户要求固定摄影、长焦、无畸变或克制时尊重其选择，在允许范围内设计张力。
"""

CAMERA_QA = """默认大胆时尚的相机专项验收：先独立观察成片，再看计划，不接受数值、自评分或“高级感”作为视觉证据。
逐格列出实际俯/仰/平视、近远尺度与空间层次，指出真正成立的主视觉格号和重复平拍格号。人物坐下、蹲下、侧背、换表情、局部特写并不自动代表相机变化。
四格及以上，至少三分之一格应有清楚可见的强俯仰或近距透视，且有两种不同的空间观看关系；其余格可克制。仅把照片转斜、加前景边框或普通景深虚化不算。服装保真、九格正确不能抵消整组机位平淡。
没有一张可独立作为时尚广告主视觉、或者整组仍近似平视中景生活照，即使姿势/场景/表情各异，也必须passed=false并指出具体弱格；不要给90分以上。不得把多样性检查本身当成审美成功保证。
明确摄影限制优先，不强迫用户要求的统一机位/克制/长焦作品符合默认角度门槛。
"""


def _number(camera: dict, key: str, index: int, minimum: float, maximum: float) -> float:
    value = camera.get(key)
    if isinstance(value, bool):
        raise ValueError(f"镜头{index} camera.{key}必须是有效数字")
    try:
        result = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"镜头{index}缺少有效数字camera.{key}") from exc
    if not math.isfinite(result) or not minimum <= result <= maximum:
        raise ValueError(f"镜头{index} camera.{key}超出有效范围")
    return result


def validate_camera_designs(shots: list[dict], *, enabled: bool, check_diversity: bool = True) -> None:
    if not enabled:
        return
    expressive = pitched = 0
    views = set()
    for index, shot in enumerate(shots, 1):
        camera = shot.get("camera") or {}
        lens = _number(camera, "lens_mm", index, 1, 2000)
        distance = _number(camera, "distance_m", index, .01, 1000)
        _number(camera, "height_m", index, 0, 1000)
        pitch = _number(camera, "pitch_deg", index, -90, 90)
        _number(camera, "roll_deg", index, -45, 45)
        for key in ("perspective_effect", "visible_geometry"):
            if len(str(camera.get(key) or "").strip()) < 8:
                raise ValueError(f"镜头{index}缺少camera.{key}的具体可见空间证据")
        expanded = lens <= 28 and distance <= 1.2
        expressive += abs(pitch) >= 25 or expanded
        pitched += abs(pitch) >= 25
        # 标注平拍与俯仰独立于姿势、构图标签；横滚不改变空间观看关系。
        views.add("up" if pitch >= 25 else "down" if pitch <= -25 else "level")
        if expanded:
            views.add("near-expanded")
    if check_diversity and len(shots) >= 4:
        minimum = math.ceil(len(shots) / 2)
        if expressive < minimum or pitched < math.ceil(len(shots) / 3):
            raise ValueError(f"SAFE_CAMERA_OVERLOAD：{len(shots)}格仅{expressive}格空间视点突破、{pitched}格强俯仰；规划至少需{minimum}格突破、其中{math.ceil(len(shots) / 3)}格强俯仰以保留生图余量。请重做真实俯仰或近距透视，换姿势、侧背、横滚及风险自评分均不能替代")
        if len(views) < 2:
            raise ValueError("SAFE_CAMERA_OVERLOAD：整组相机空间关系相同；需形成至少两种实际观看关系，不能复制同一低位/俯视")


def camera_execution(shot: dict) -> str:
    """把角度数值转成生图可执行语言，保留零值，不让模型只读到服装动作。"""
    camera = shot.get("camera") or {}
    pitch = camera.get("pitch_deg")
    roll = camera.get("roll_deg")
    if isinstance(pitch, bool):
        return ""
    try:
        pitch = float(pitch)
    except (TypeError, ValueError):
        return ""
    if not math.isfinite(pitch):
        return ""
    view = "LOOK UP" if pitch > 5 else "LOOK DOWN" if pitch < -5 else "NEAR-LEVEL VIEW"
    try:
        near_wide = float(camera.get("lens_mm")) <= 28 and float(camera.get("distance_m")) <= 1.2
    except (TypeError, ValueError):
        near_wide = False
    perspective = ("CLOSE WIDE PERSPECTIVE: the assigned nearest garment/body plane visibly expands against a smaller receding background; a flat reflection or tight crop is insufficient. " if near_wide else "")
    if near_wide and float(camera.get("lens_mm")) <= 20 and float(camera.get("distance_m")) <= 1:
        perspective = ("ULTRA-WIDE NEAR-FIELD PERSPECTIVE: put the assigned garment/body plane very close to the lens, "
                       "visibly enlarge it against rapidly receding smaller architecture and body planes. "
                       "Keep the face farther from the lens if needed to preserve identity; do not substitute a distant wide establishing shot. "
                       + perspective)
    return (perspective + f"{view}, optical axis pitch {pitch} degrees (+up/-down), camera {camera.get('height_m')}m above ground, "
            f"{camera.get('distance_m')}m from emphasized foreground, {camera.get('lens_mm')}mm; "
            f"roll {roll} degrees INSIDE the photograph. Visible spatial result: {camera.get('perspective_effect', '')}")
