"""紧凑的运行时分镜协议；不反复传输完整导演手册或要求模型重写公共事实。"""
from __future__ import annotations

import copy
import json
import re

from .lookbook_brief import bold_direction_active, product_direction, delivery_story_rules
from .lookbook_camera import CAMERA_DESIGN_RULES, CAMERA_GEOMETRY_RULES
from .lookbook_camera_intent import camera_direction, camera_intent_rules
from .lookbook_creativity import IMAGE_DESIGN_RULES
from .lookbook_performance import PERFORMANCE_PLANNING_RULES

PLANNER_VERSION = "lookbook-compact-plan-v3"
CAMERA_FIELDS = ("lens_mm", "projection", "distance_m", "height_m", "pitch_deg", "roll_deg", "shot_size", "position", "visible_geometry")
DESIGN_FIELDS = ("visible_idea", "body_state", "frame_pattern")
CAMERA_NUMBERS = {"lens_mm", "distance_m", "height_m", "pitch_deg", "roll_deg"}
CAMERA_LABELS = set(CAMERA_FIELDS) | {"perspective_effect", "angle", "height", "tilt", "framing", "focus_strategy"}


class CompactCameraFormatError(ValueError):
    """携带所有异常机位位置，让唯一一次纠正只补缺失的摄影决定。"""

    def __init__(self, issues: list[dict]):
        self.issues = issues
        super().__init__("；".join(f"输出{item['output_index']}镜头{item['panel_index']}：{item['problem']}" for item in issues))


def normalize_compact_camera(value, *, required: bool) -> dict:
    """只按字段名或完整旧位置表还原，绝不猜漏项、截断或填默认机位。"""
    if isinstance(value, list):
        labeled = [re.fullmatch(r"\s*([a-z_]+)\s*[:：]\s*(.*)", item, re.S) if isinstance(item, str) else None for item in value]
        if labeled and all(match and match[1] in CAMERA_LABELS for match in labeled):
            camera = {}
            for match in labeled:
                if match[1] in camera:
                    raise ValueError(f"camera字段{match[1]}重复，无法确定机位")
                camera[match[1]] = match[2].strip()
        else:
            if len(value) != len(CAMERA_FIELDS):
                raise ValueError(f"紧凑镜头camera数组必须恰好{len(CAMERA_FIELDS)}项，实际{len(value)}项；请用具名camera补全，不能猜测缺失位置")
            camera = {}
            for field, item, match in zip(CAMERA_FIELDS, value, labeled):
                if match and match[1] in CAMERA_LABELS:
                    if match[1] != field:
                        raise ValueError(f"camera数组字段错位：{field}位置收到{match[1]}，请用具名camera修正")
                    item = match[2].strip()
                camera[field] = item
    elif isinstance(value, dict):
        camera = dict(value)
    elif required:
        raise ValueError("camera必须为包含完整拍摄决定的具名对象")
    else:
        return value
    if required:
        missing = [field for field in CAMERA_FIELDS if camera.get(field) is None or camera.get(field) == ""]
        if missing:
            raise ValueError("camera缺少明确字段：" + ", ".join(missing))
    for field in CAMERA_NUMBERS:
        number = camera.get(field)
        if isinstance(number, str) and re.fullmatch(r"-?\d+(?:\.\d+)?", number):
            camera[field] = json.loads(number)
    return camera


def remove_duplicate_json_closer(value: str) -> str:
    """仅移除末尾闭合序列里多写的一枚括号；不补内容、不闭合截断字符串。"""
    ending = re.search(r"[\s\]}]+$", value)
    if not ending:
        return value
    prefix = value[:ending.start()]
    stack, quoted, escaped = [], False, False
    for char in prefix:
        if quoted:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                quoted = False
        elif char == '"':
            quoted = True
        elif char in "[{":
            stack.append(char)
        elif char in "]}":
            if not stack or stack.pop() != ("[" if char == "]" else "{"):
                return value
    if quoted or not stack:
        return value
    expected = "".join("]" if char == "[" else "}" for char in reversed(stack))
    actual = re.sub(r"\s", "", ending.group(0))
    if len(actual) == len(expected) + 1 and any(actual[:i] + actual[i+1:] == expected for i in range(len(actual))):
        candidate = prefix + expected
        try:
            json.loads(candidate)
        except json.JSONDecodeError:
            return value
        return candidate
    return value

PLANNER_SYSTEM = """你是Lookbook时尚摄影导演。仅输出紧凑JSON，不写分析或Markdown。
用户明确要求优先，人物身份、指定衣物结构、场景事实、输出数与版式必须保留。参考图按随图标签分别控制人物、商品、场景、姿态，不把人物参考的原机位锁死，不把风格参考当身份。身份保留面部几何、发型和体态；肤色曝光、天气和光线遵从用户及实际环境。仅改变用户要求替换的衣物。
第一轮情境已完成，只补可执行照片，不重讲故事、不扩写设定。围绕本次视觉命题联合设计全部镜头，形成可独立成立的主视觉与强弱节奏。用户给了故事顺序就保留，未给剧情则不强编事件。坐蹲、侧背和换表情不能代替机位变化，神态优雅不要求相机保守。
保真是整组连续性要求，不是每格验货；商品被明确主推时至少三分之二格dominant，并由计划说明实际可见证据，覆盖真实廓形。未指定商品时允许脸部和局部。服装体积、开口、搭配与配饰不随动作改版。
共同身份、衣着、环境、物理光源与摄影表面只写campaign_bible一次；用真实光源和肤质，保留用户指定的胶片影调/颗粒，不默认硬光、暖滤镜或虚假光晕。镜头变化保留场景结构和运动/视线轴，不凭空换店铺或复制人物。反射要有真实光学来源。
每格只写独有的可见画面、动作、表情、重心接触、机位和构图。动作要具体，接触要有衣料受力；脸不可见就明确写不可见。普通站姿的角度换词不能算新画面。角度在照片内部执行，拼图分隔线保持端正。
字段不要互相复述：image_design的visible_idea写画面吸引点；action_chain写动作；composition写取景裁切；camera的visible_geometry写近远尺度和上下平面的证据。每个文本字段尽量8–20个汉字，必要的用户细节可以延长。camera使用示例中的具名对象，九个必要字段逐个填写，禁止用位置数组、把两个字段合成一项或返回null。image_design仍按示例固定顺序输出三项数组。每格不要增加未列出的说明字段。九格整份JSON目标4500–6500字符，紧凑书写；不靠删掉真实视觉决定凑字数。
"""


def compact_planning_request(snapshot: dict, layout: dict) -> tuple[str, str]:
    options = snapshot.get("options") or {}
    story = options.get("lookbook_story") or {}
    product = product_direction(options)
    style = options.get("lookbook_style") or {}
    # 内置时尚技能已编译为上面的执行原则，只有自定义/其他风格需要原始风格说明。
    style_context = {key: style[key] for key in ("id", "name", "description") if style.get(key)}
    if style.get("id") == "auto":
        decision = options.get("lookbook_auto_decision") or {}
        style_context["selected"] = {key: decision[key] for key in ("selected_style_id", "selected_style_name", "art_direction") if decision.get(key)}
    if style.get("id") != "fashion-advertising" or style.get("source") != "builtin":
        style_context["prompt"] = style.get("prompt") or ""
    context = {key: story[key] for key in ("title", "story", "intent", "creative_concept", "camera_intent", "reference_facts", "creative_extensions", "beats") if story.get(key)}
    panel = {
        "index": 1,
        "image_design": ["可见画面吸引点", "本格body_state枚举值", "本格frame_pattern枚举值"],
        "action_chain": "动作", "micro_expression": "反应缘由与被捕捉的眼眉/嘴颊变化；脸不可见则说明", "weight_and_contact": "重心接触与受力",
        "camera": {"lens_mm": None, "projection": "rectilinear或fisheye", "distance_m": None,
                   "height_m": None, "pitch_deg": None, "roll_deg": None, "shot_size": "景别",
                   "position": "摄影师位置与看向", "visible_geometry": "近远尺度与上下平面"},
        "composition": "画框关系与裁切", "wardrobe_visibility": "本格衣物可见范围",
    }
    if product:
        panel.update(product_focus="主推商品如何吸引注意", product_emphasis="dominant或supporting或none")
    count = int(snapshot.get("count") or 1)
    panels = int(layout.get("panel_count") or 1) if layout.get("explicit") else 1
    output = {"index": 1, "panel_cards": [panel]} if panels > 1 else panel
    schema = {"plan_version": PLANNER_VERSION,
              "campaign_bible": {"identity": "面部发型关键特征", "wardrobe": "实际衣物与关键配饰",
                                 "environment": "共享地点", "physical_light": "世界空间物理光源",
                                 "photographic_surface": "色彩/胶片或数字表面", "axis_map": "运动与视线方向",
                                 "performance_direction": "本次情境的情绪主线与一眼可读的表演峰值；用户无统一中性要求时不能全组微弱反应",
                                 "camera_intensity": camera_direction(options).get("expression_level", 4)},
              "shot_cards": [output]}
    system = PLANNER_SYSTEM + "\n" + IMAGE_DESIGN_RULES
    if camera_direction(options):
        system += "\n" + CAMERA_GEOMETRY_RULES
    elif bold_direction_active(options):
        system += "\n" + CAMERA_DESIGN_RULES
    system += "\n已完成的本次情境与参考事实：" + json.dumps(context, ensure_ascii=False, separators=(",", ":"))
    system += "\n" + camera_intent_rules(options)
    system += "\n" + PERFORMANCE_PLANNING_RULES
    system += "\n" + delivery_story_rules(count, layout)
    message = (f"交付恰好{count}个shot_cards，每个输出恰好{panels}格，输出及格内index均从1连续编号。"
               "单幅不嵌套panel_cards，多格必须使用panel_cards。保持一次联合设计，不输出render_prompt、风险自评分或每格重复的公共设定。"
               "camera.perspective_effect无需另写，其可见结果统一写入visible_geometry；特殊光线或慢门如确有必要，可额外写lighting/capture_method，否则省略。"
               "无必要不输出商品放大框；易丢失的可见小结构可在campaign_bible.product_direction.detail_regions提供最多2个原图归一化框，不能杜撰。"
               "\n用户原始需求（完整保留）：" + str(options.get("instruction") or "依据参考图创作")
               + "\n风格：" + json.dumps(style_context, ensure_ascii=False, separators=(",", ":"))
               + "\n版式：" + json.dumps({key: layout[key] for key in ("explicit", "rows", "columns", "panel_count", "cell_aspect_ratio", "output_aspect_ratio", "gap_prompt") if key in layout}, ensure_ascii=False, separators=(",", ":"))
               + "\n明确主推商品：" + json.dumps(product, ensure_ascii=False, separators=(",", ":"))
               + ("\n用户开启的研究摘要：" + str(options["search_context"]) if options.get("search_context") else "")
               + "\ncamera必须用具名对象，必要字段=" + json.dumps(CAMERA_FIELDS)
               + "；image_design固定顺序=" + json.dumps(DESIGN_FIELDS)
               + "。示例null表示由你按本格设计填写的真实数字，不能原样返回null；镜头距离为距强调的前景平面，机位高度为距地面，pitch_deg正仰负俯，roll_deg仅影响照片内部。"
               + "\nJSON结构：" + json.dumps(schema, ensure_ascii=False, separators=(",", ":")))
    series_size = panels if panels > 1 else count
    if not camera_direction(options) and bold_direction_active(options) and series_size >= 4:
        message = (f"本次机位数量请准确核对：{'每张拼图' if panels > 1 else '整组独立图片'}共{series_size}格，"
                   f"至少{(series_size+1)//2}格空间突破，其中至少{(series_size+2)//3}格真实强俯仰；不能向下取整。\n" + message)
    if len(message) > 18000:
        system += "\n本次完整交付要求与JSON结构：" + message
        message = "观察参考图，按系统上下文中完整保留的本次用户要求、情境与JSON结构输出紧凑分镜。"
    return system, message


def expand_compact_plan(data: dict, snapshot: dict, *, expected_compact: bool = False) -> dict:
    """只适配旧内部结构，不填造缺失的摄影决定；核心字段仍由原校验负责。"""
    if not isinstance(data, dict):
        return data
    version = data.get("plan_version")
    versions = {PLANNER_VERSION, "lookbook-compact-plan-v2", "lookbook-compact-plan-v1"}
    if version not in versions and not (expected_compact and not version):
        return data
    strict_visual = version in versions or (expected_compact and isinstance(data.get("campaign_bible"), dict)
                    and "reference_roles" not in data["campaign_bible"]
                    and all(data["campaign_bible"].get(key) for key in ("identity", "wardrobe", "environment", "physical_light", "photographic_surface")))
    data = copy.deepcopy(data)
    data["plan_version"] = PLANNER_VERSION
    bible = data.get("campaign_bible")
    if not isinstance(bible, dict):
        return data
    options = snapshot.get("options") or {}
    story = options.get("lookbook_story") or {}
    product = product_direction(options)
    bible.setdefault("reference_roles", [{"reference_index": i, "roles": [ref.get("lookbook_role") or ref.get("reference_type") or "GENERAL_MOOD"]} for i, ref in enumerate(snapshot.get("inputs") or [], 1)])
    supplied_product = bible.get("product_direction") or {}
    bible["product_direction"] = {**supplied_product, **(product or {"target": "整体造型", "coverage": ["按逐格可见范围呈现现有造型"]})}
    bible.setdefault("performance_amplitude", "按逐格动作与重心接触执行")
    bible.setdefault("facial_emotion", "按逐格表情与视线执行")
    bible.setdefault("continuity_ledger", ["保持共享身份、衣物、环境及物理光源"])
    if direction := camera_direction(options):
        # 第一阶段已有的语义强度直接继承，不能因漏抄元数据重写整个摄影方案。
        bible.setdefault("camera_intensity", direction["expression_level"])
    data.setdefault("logline", story.get("title") or "")
    camera_issues = []
    for output_index, output in enumerate(data.get("shot_cards") or [], 1):
        if not isinstance(output, dict):
            continue
        for panel_index, panel in enumerate(output.get("panel_cards") or [output], 1):
            if not isinstance(panel, dict):
                continue
            camera_invalid = False
            try:
                if "camera" in panel or strict_visual:
                    panel["camera"] = normalize_compact_camera(panel.get("camera"), required=strict_visual)
            except ValueError as exc:
                camera_invalid = True
                camera_issues.append({"output_index": output_index, "panel_index": panel_index, "problem": str(exc)})
            for key, fields in (("image_design", DESIGN_FIELDS),):
                values = panel.get(key)
                if isinstance(values, list):
                    if len(values) != len(fields):
                        raise ValueError(f"紧凑镜头{key}数组必须恰好{len(fields)}项，不能省略视觉决定")
                    normalized = {}
                    for field, value in zip(fields, values):
                        # 某些上游会给位置数组加回 schema 的字段名前缀；只移除
                        # 与当前位置完全匹配的标签，不猜测字段顺序或改写视觉决定。
                        if isinstance(value, str) and value.startswith(field + ":"):
                            value = value[len(field) + 1:].strip()
                        normalized[field] = value
                    panel[key] = normalized
            if strict_visual:
                for key in ("image_design", "action_chain", "micro_expression", "weight_and_contact", "camera", "composition", "wardrobe_visibility"):
                    if key == "camera" and camera_invalid:
                        continue
                    if not panel.get(key):
                        raise ValueError(f"紧凑镜头缺少实际视觉决定：{key}")
            idea = (panel.get("image_design") or {}).get("visible_idea") or ""
            panel.setdefault("beat", idea)
            panel.setdefault("story_purpose", idea)
            panel.setdefault("continuity_in", idea)
            panel.setdefault("continuity_out", idea)
            panel.setdefault("wardrobe_focus", product.get("target") or "整体造型")
            panel.setdefault("product_focus", panel.get("wardrobe_focus"))
            panel.setdefault("product_visibility", panel.get("wardrobe_visibility"))
            if not panel.get("lighting"):
                panel["lighting"] = bible.get("physical_light")
                panel["lighting_inherited"] = True
            camera = panel.get("camera")
            if isinstance(camera, dict):
                camera.setdefault("perspective_effect", camera.get("visible_geometry"))
                camera.setdefault("angle", f"光轴俯仰{camera['pitch_deg']}度" if camera.get("pitch_deg") is not None else "")
        panels = output.get("panel_cards")
        if isinstance(panels, list) and panels and isinstance(panels[0], dict) and isinstance(panels[-1], dict):
            for key in ("beat", "story_purpose", "continuity_in", "wardrobe_focus", "wardrobe_visibility", "camera", "action_chain", "micro_expression", "weight_and_contact", "composition", "lighting"):
                output.setdefault(key, panels[0].get(key))
            output.setdefault("continuity_out", panels[-1].get("continuity_out"))
    if camera_issues:
        raise CompactCameraFormatError(camera_issues)
    return data


def can_patch_plan(data, count: int) -> bool:
    return (isinstance(data, dict) and isinstance(data.get("campaign_bible"), dict)
            and isinstance(data.get("shot_cards"), list) and len(data["shot_cards"]) == count
            and all(isinstance(card, dict) and card.get("index") == i for i, card in enumerate(data["shot_cards"], 1)))


def patch_message(error: str | ValueError) -> str:
    if isinstance(error, CompactCameraFormatError):
        return ("仅下列机位格式无效：" + json.dumps(error.issues, ensure_ascii=False, separators=(",", ":"))
                + "。不重写整份方案，不改动作、表情、构图或其他正确格；只补这些位置的完整camera具名对象，"
                "以原设计与参考为依据填写真实拍摄决定，不猜默认数值，不返回数组。"
                "只输出JSON：{\"camera_patches\":[{\"output_index\":1,\"panel_index\":1,\"camera\":{}}]}。"
                "两个index是输出/格内位置，独立照片的panel_index固定为1。每个camera必要字段为"
                + json.dumps(CAMERA_FIELDS) + "，不能遗漏。")
    return ("分镜校验失败：" + str(error)[:600]
            + "。保留原方案已正确的格子，只修复导致失败的少数格或共享字段，不重写整份方案。"
            "若只缺一个强机位，就重新导演一格的真实机位、构图和可见几何，不得只虚报角度数字。"
            "只输出紧凑JSON：{\"campaign_bible_patch\":{},\"panel_patches\":[{\"output_index\":1,\"panel_index\":1,\"panel\":{}}]}。"
            "output_index为输出编号，panel_index为格内位置；panel必须是该格完整的紧凑镜头卡，保留所有必需视觉字段。"
            "拼图的panel.index为格号，独立单幅的panel.index为输出编号。未改的共享字段和格子不要输出。")


def apply_plan_patch(original: dict, patch: dict) -> dict:
    if not isinstance(patch, dict):
        raise ValueError("分镜补丁必须为对象")
    # 兼容仍返回完整JSON的上游；不因此增加额外请求。
    if "shot_cards" in patch:
        return patch
    bible_patch = patch.get("campaign_bible_patch") or {}
    changes = patch.get("panel_patches") or []
    camera_changes = patch.get("camera_patches") or []
    if not isinstance(bible_patch, dict) or not isinstance(changes, list) or not isinstance(camera_changes, list) or not (bible_patch or changes or camera_changes):
        raise ValueError("分镜补丁缺少有效的共享字段或镜头修改")
    result = copy.deepcopy(original)
    result["campaign_bible"].update(bible_patch)
    seen = set()
    for change in changes:
        if not isinstance(change, dict):
            raise ValueError("分镜补丁条目必须为对象")
        output_index, panel_index = change.get("output_index"), change.get("panel_index")
        if (type(output_index) is not int or type(panel_index) is not int
                or not 1 <= output_index <= len(result["shot_cards"]) or panel_index < 1):
            raise ValueError("分镜补丁的输出或格号超出范围")
        key = (output_index, panel_index)
        if key in seen:
            raise ValueError("分镜补丁重复修改同一格")
        seen.add(key)
        output, panel = result["shot_cards"][output_index - 1], change.get("panel")
        panels = output.get("panel_cards")
        expected_index = panel_index if isinstance(panels, list) else output_index
        if not isinstance(panel, dict) or panel.get("index") != expected_index:
            raise ValueError("分镜补丁缺少完整镜头卡或镜头编号不一致")
        if isinstance(panels, list):
            if panel_index > len(panels) + 1:
                raise ValueError("分镜补丁不能跳过缺失格号")
            if panel_index == len(panels) + 1:
                panels.append(panel)
            else:
                panels[panel_index - 1] = panel
        elif panel_index == 1:
            result["shot_cards"][output_index - 1] = panel
        else:
            raise ValueError("独立单幅没有额外分格")
    for change in camera_changes:
        if not isinstance(change, dict):
            raise ValueError("机位补丁条目必须为对象")
        output_index, panel_index = change.get("output_index"), change.get("panel_index")
        if (type(output_index) is not int or type(panel_index) is not int
                or not 1 <= output_index <= len(result["shot_cards"]) or panel_index < 1):
            raise ValueError("机位补丁的输出或格号超出范围")
        key = (output_index, panel_index)
        if key in seen:
            raise ValueError("分镜补丁重复修改同一格")
        seen.add(key)
        output = result["shot_cards"][output_index - 1]
        panels = output.get("panel_cards")
        if isinstance(panels, list):
            if panel_index > len(panels):
                raise ValueError("机位补丁不能新增或跳过格号")
            panel = panels[panel_index - 1]
        elif panel_index == 1:
            panel = output
        else:
            raise ValueError("独立单幅没有额外分格")
        if not isinstance(change.get("camera"), dict) or not isinstance(panel, dict):
            raise ValueError("机位补丁必须提供camera具名对象和有效镜头")
        panel["camera"] = change["camera"]
    return result
