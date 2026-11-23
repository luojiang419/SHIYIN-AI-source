"""Qwen Image 2.1模型提示词与首参考画幅适配（不修改原图）。"""
from io import BytesIO
import base64
import re
from PIL import Image, ImageOps

PROFILE_ID = "qwen-image-2.1"
PROFILE_VERSION = "2026.10.15"


def is_qwen21(model: str) -> bool:
    return bool(re.search(r"qwen[-_ ]?(?:image[-_ ]?)?2[._-]1(?:\b|[-_])", str(model), re.I))


def align_reference_canvas(path: str, size: str, *, max_edge: int = 1536):
    """本地编辑服务从首参考构建latent；延展背景匹配目标比例，防止中心裁人。"""
    match = re.fullmatch(r"(\d+)x(\d+)", str(size))
    if not match:
        return None
    width, height = map(int, match.groups())
    if min(width, height) < 64 or max(width, height) > 4096:
        return None
    with Image.open(path) as source:
        image = ImageOps.exif_transpose(source).convert("RGBA")
        if abs((image.width / image.height) / (width / height) - 1) < .01:
            return None
        scale = min(1, max(64, min(4096, max_edge)) / max(width, height))
        canvas_size = (round(width * scale), round(height * scale))
        contained = ImageOps.contain(image, canvas_size, Image.Resampling.LANCZOS)
        canvas = Image.new("RGB", canvas_size, (238, 238, 238))
        left, top = (canvas.width-contained.width)//2, (canvas.height-contained.height)//2
        canvas.paste(contained, (left, top), contained)
        # 延展边缘背景，避免模型把大块纯色补白当成必须保留的相纸边框。
        right, bottom = left + contained.width, top + contained.height
        if left:
            canvas.paste(canvas.crop((left, top, left+1, bottom)).resize((left, contained.height)), (0, top))
        if right < canvas.width:
            canvas.paste(canvas.crop((right-1, top, right, bottom)).resize((canvas.width-right, contained.height)), (right, top))
        if top:
            canvas.paste(canvas.crop((0, top, canvas.width, top+1)).resize((canvas.width, top)), (0, 0))
        if bottom < canvas.height:
            canvas.paste(canvas.crop((0, bottom-1, canvas.width, bottom)).resize((canvas.width, canvas.height-bottom)), (0, bottom))
        output = BytesIO()
        canvas.save(output, format="PNG")
        return output.getvalue()


def local_edit_request_size(size: str, *, max_edge: int = 1024, max_pixels: int | None = None) -> str:
    """旧服务保持1MP保护；报告原生画幅能力的新服务使用其已验证的像素预算。"""
    match = re.fullmatch(r"(\d+)x(\d+)", str(size))
    if not match:
        return size
    width, height = map(int, match.groups())
    if min(width, height) < 64:
        return size
    scale = min(1.0, max_edge / max(width, height), (max_pixels / (width * height)) ** .5 if max_pixels else 1.0)
    if scale == 1:
        return size
    return f"{max(64, round(width*scale))}x{max(64, round(height*scale))}"


def restore_requested_size(raw: dict, size: str) -> None:
    width, height = map(int, size.split("x"))
    for item in raw.get("data") or []:
        if not isinstance(item, dict) or not item.get("b64_json"):
            continue
        with Image.open(BytesIO(base64.b64decode(item["b64_json"]))) as image:
            if image.size == (width, height):
                continue
            output = BytesIO()
            # 仅放大并恢复API请求像素；不执行fit/中心裁切。
            image.resize((width, height), Image.Resampling.LANCZOS).save(output, format="PNG")
            item["b64_json"] = base64.b64encode(output.getvalue()).decode("ascii")


def framing_instruction(shot: dict) -> str:
    camera = shot.get("camera") or {}
    size = str(camera.get("shot_size") or shot.get("shot_size") or "")
    if re.search(r"特写|细节|局部|detail|close.up|颈下|脖子以下|neck.down", size, re.I):
        return "执行此格明确指定的局部或特写范围，不扩大为全身照。"
    if re.search(r"产品|商品|静物|平铺|packshot|still.life|product", size, re.I):
        return "商品主体及其指定结构完整位于画框内，保持计划要求的产品景别。"
    view = " ".join(_text(shot.get(k)) for k in ("composition", "micro_expression")) + " " + _text(camera.get("position")) + " " + _text(camera.get("visible_geometry"))
    back_view = bool(re.search(r"背面|背影|正后方|面部不可见|back view|rear view", view, re.I))
    side_view = not back_view and bool(re.search(r"侧面|侧脸|side view|profile view", view, re.I))
    face = "后脑与头发轮廓" if back_view else ("完整侧脸轮廓" if side_view else "完整脸部")
    direction = "保持背对相机，不回头、不展示正面脸。" if back_view else ("严格按指定侧面机位拍摄，只见朝向相机一侧的眼睛与面部轮廓，不转回正面。" if side_view else "")
    if re.search(r"全身|全景|远景|full.body|full.length|wide shot", size, re.I):
        return direction + f"完整全身构图：头发最高点、{face}、双脚与鞋底均在画面内；头顶上方及鞋底下方各留约5%安全空间，人物整体缩小到该画框内。"
    if back_view:
        return "保持背面镜头，完整头顶与后脑在画框内，不回头；裁切只发生在此镜头指定的身体下缘。"
    if side_view:
        return direction + "头顶与完整侧脸轮廓在画框内，裁切只发生在此镜头指定的身体下缘。"
    return "人物镜头的完整脸部与头顶位于画框内并清楚可见，裁切只发生在此镜头指定的身体下缘。"


def _text(value):
    if isinstance(value, dict):
        return "；".join(f"{k}：{_text(v)}" for k, v in value.items() if v)
    if isinstance(value, list):
        return "；".join(_text(v) for v in value if v)
    return str(value or "").strip()


def lookbook_prompt(snapshot: dict, card: dict, references: list, *, single_panel: bool = False) -> str:
    """已完成的导演规划转为Qwen编辑指令，不再灌入通用过程契约/JSON。"""
    options = snapshot.get("options") or {}
    from .lookbook_camera_intent import camera_intent_rules
    from .lookbook_performance import PERFORMANCE_EXECUTION_RULES
    bible = options.get("lookbook_bible") or {}
    layout = options.get("lookbook_layout_intent") or {}
    grid = not single_panel and layout.get("explicit") and int(layout.get("panel_count") or 1) > 1
    panels = (card.get("panel_cards") or [card]) if grid else [(card.get("panel_cards") or [card])[0]]
    if grid:
        opening = f"制作一张包含{layout.get('rows', 1)}行{layout.get('columns', len(panels))}列、共{len(panels)}格的时装摄影组图。每格独立构图，按从左到右、从上到下的顺序呈现。"
        if re.search(r"同一位|一位|一个人|单人|single person|one (?:person|model|woman|man)", str(options.get('instruction') or ''), re.I) and not re.search(r"双人|多人|[二三四五六七八九两2-9]位|[二三四五六七八九两2-9]个(?:人|模特)|two people|multiple people", str(options.get('instruction') or ''), re.I):
            opening += f"每格只出现参考中的一位人物一次，整张图总共{len(panels)}个人物形象；同一格不并排展示多个角度，不添加重复人物。商品细节参考只用于还原衣物，不作为新增人物或分格。"
    else:
        opening = ("以参考素材制作" if references else "画面是") + "一张独立的真实时装摄影照片，整个画面是一幅照片。"
    role_map = "；".join(f"<image{i}>用于{r.get('lookbook_role') or r.get('reference_type') or r.get('role') or '参考素材'}" for i, r in enumerate(references, 1))
    # 分格只编号描述一次，避免Qwen将前置逐格摘要与后文逐格明细画成两组人物。
    framing = "各格的景别与正侧背朝向以对应镜头为准；全身镜头完整保留头顶与鞋底。" if grid else framing_instruction(panels[0])
    brief = "本次只拍摄下述一个机位的一张独立照片，只出现此镜头指定的人物，不添加其他视角、分格或重复人物。" if single_panel else "用户需求：" + str(options.get("instruction") or "依据参考素材设计时装摄影。")
    lines = [opening, framing, "参考来源：" + role_map if role_map else "", brief]
    lines.append(PERFORMANCE_EXECUTION_RULES)
    if not single_panel:
        lines.append(camera_intent_rules(options, stage="generation"))
    if references:
        lines.append("保留人物参考中的同一人身份与可辨识配饰；服装、商品、姿态、场景参考分别只拥有其指定属性，不能互换。")
    for key, label in (("wardrobe", "服装"), ("products", "商品"), ("product_direction", "商品保留"), ("environment", "场景"), ("location", "地点"), ("physical_light", "光线"), ("lighting", "照明"), ("palette", "色彩"), ("photographic_surface", "摄影质感"), ("performance_direction", "表演主线")):
        if bible.get(key):
            value = bible[key]
            if single_panel and key == "product_direction" and isinstance(value, dict):
                value = {k: v for k, v in value.items() if k in ("target", "immutable_features")}
            lines.append(label + "：" + _text(value))
    for index, panel in enumerate(panels, 1):
        details = [f"第{index}格：" if grid else "画面构图：", framing_instruction(panel)]
        if (panel.get("image_design") or {}).get("visible_idea"):
            details.append(panel["image_design"]["visible_idea"])
        if panel.get("render_prompt") and not any(panel.get(k) for k in ("action_chain", "composition", "camera")):
            details.append(_text(panel["render_prompt"]))
        for key in ("capture_method", "action_chain", "micro_expression", "weight_and_contact", "scene_region", "scene_extension", "composition", "lighting", "wardrobe_focus", "wardrobe_visibility", "product_focus", "product_visibility"):
            if panel.get(key):
                details.append(_text(panel[key]))
        camera = panel.get("camera") or {}
        for key in ("shot_size", "angle", "height", "framing", "position", "visible_geometry", "perspective_effect", "focus_strategy", "tilt"):
            if camera.get(key):
                details.append(_text(camera[key]))
        if camera.get("lens_mm"):
            details.append(f"焦距{camera['lens_mm']}mm，{camera.get('projection') or '直线透视'}。")
        if camera.get("distance_m"):
            details.append(f"相机距离主体{camera['distance_m']}米。")
        if camera.get("height_m") is not None:
            details.append(f"机位距地面{camera['height_m']}米。")
        if camera.get("pitch_deg") is not None:
            details.append(f"光轴俯仰{camera['pitch_deg']}度，正值向上仰、负值向下俯，必须在上下平面与前后尺度中真实可见；坐蹲姿势不能代替相机俯仰。")
        if camera.get("roll_deg") is not None:
            details.append(f"照片内部横滚{camera['roll_deg']}度，拼图分隔线保持端正。")
        lines.append(" ".join(details))
    lines.append("严格保留每格指定景别与主体数量。画面不添加未要求的文字、边框或其他照片。")
    result = "\n".join(line for line in lines if line)
    if len(result) > 11000:
        raise ValueError("Qwen 2.1当前分格规划过长，请减少单张拼图的分格数或重复描述；未截断任何镜头要求")
    return result


def compile_optimizer_prompt(original: str, analysis: dict, references: list) -> str:
    rewritten = str(analysis.get("rewritten_prompt") or "").strip()
    if rewritten:
        return rewritten
    # 兼容旧助手返回的结构化字段；采用可读描述而不是原文+JSON重复灌入。
    fields = ("intent_summary", "subject", "action", "environment", "composition", "camera_lighting", "style_context", "text_requirements", "negative_constraints")
    text = "。".join(_text(analysis[k]) for k in fields if analysis.get(k)) or original
    if references:
        text += "。" + "；".join(f"<image{i}>：{r.get('lookbook_role') or r.get('reference_type') or r.get('name') or '参考素材'}" for i, r in enumerate(references, 1))
    return text
