"""服装主导的 Lookbook 两阶段创作契约；不包含网络或任务存储。"""
from __future__ import annotations

import json
import re
from typing import Any
from .lookbook_photography import CREATIVE_DIRECTION
from .lookbook_creativity import IMAGE_DESIGN_RULES, validate_image_designs
from .lookbook_camera import CAMERA_DESIGN_RULES, CAMERA_GEOMETRY_RULES, camera_execution, validate_camera_designs
from .lookbook_camera_intent import camera_direction, camera_intent_rules, normalize_camera_direction
from .lookbook_performance import PERFORMANCE_EXECUTION_RULES, PERFORMANCE_PLANNING_RULES

STORY_VERSION = "lookbook-editorial-story-v5"
DIRECTING_REVISION = "editorial-delivery-v9"
REFERENCE_LIMIT = 14  # 与现有图片路由及通用参考契约一致；解析不能静默截为12张。

STORY_SYSTEM = """你是 Lookbook 时尚创意总监。这是第一次独立会话，只综合参考图片并确定故事与立意，下一次会话才编写生图分镜。
优先级：用户明确要求 > 身份与指定商品事实 > 鲜明的摄影立意与画面吸引力 > 服务立意的人物、空间和动作。连续生活情境是可选形式，不压过摄影创意。
Lookbook是穿着的人有生活、服装自然成为视觉中心，不是道具主导的短片。先读廓形、面料、剪裁、露肤/开口、层次、搭配与适合的气质，再设计让这些特点自然显现的情境。
用户提供具体故事时保留其人物目的与事件。用户没有提供剧情时，先提出时尚视觉概念和一个拍摄情境，beats可描述互补的视觉研究，不自动编造抵达、等待、走路、离场等过程。构图、轮廓、触感、透视与人物态度本身可以构成内容；不要让自编剧情限制广告主视觉。
服装展示价值按整组分配，不要求每格证明剪裁或展示完整衣服。脸部表情、手指触摸面料的亲密特写、环境中的身体关系都可以独立成图。未指定商品时以人物现有完整造型为主，指定商品时给该商品合理的关键细节和廓形覆盖，其余画面仍可表现人。
核心创作任务：从这张图独有的空间、光线、材质与人物气质提炼一个视觉吸引点，再给一个简洁开放的拍摄情境。情绪、触感、形体、图形与空间都可承载摄影观点，不固定“全身＋脸部＋手摸衣料”的组合；每种画面须对本次概念有作用。没有生活剧情也可以是时尚肖像组照，不硬编赴约或试穿故事。
禁止默认“整理腰线→试走→停步→回身→正面站定”、开拍准备、确认穿着、九次确认等检查式叙事。不要把保守延展衣服背面解释成保守构图；可以近拍、俯拍、偏心、前景切入并保留有意裁切。棚拍也要有表情温差和身体线条，不能默认全程沉静。根据具体图选择情绪，不把全程微笑当作新模板。
按输入角色逐图综合：人物图锁身份与可见衣着，不锁原姿势/摄影机位/背景；只有明确场景参考锁地点结构，仍不锁相机位置。商品图锁商品结构，材质图锁纹理，姿态/版式参考只控制对应层。没有单独场景图时可从人物图环境自然延展相邻空间，不要求每幅都带原背景。
把可见事实与创作扩展分开。白衣的露腰、系带、两件式结构不可误读为完整连衣裙；不明确的结构/背面只能保守推断，不杜撰品牌、性能或私人人物关系。能力未知相机不可假设能回放影像。
故事必须简短连续（建议100–160中文字符）；用户已有情景/完整故事时忠实保留目的、顺序和立意，仅补服装与摄影执行空间。用户明确改衣/改场景时优先遵从。
摄影意图只写摄影方向，不预先排定逐格焦段、顺序和角度菜单；把镜头设计空间留给第二阶段。不设30°方位配额，也不按正侧背轮换；不同画面要改变可见的形体、空间或时间关系。有行动轴时保持局部连续。独立输出1张且未要求拼格时才只设计一个瞬间；一张多宫格仍包含多个不同瞬间。
参数与所选风格保持用户优先；settings只建议未明确的值，不让故事中的镜头数字覆盖用户交付数量。无需联网；不要输出生图长提示词。
指定卖什么就围绕什么创作：用户主推牛仔裤时，wardrobe.focus_mode必须为product，target必须指向参考图的牛仔裤，不能回退成整体造型或黑色上衣。服装细节的触碰也应落在主推商品。人物表情可以服务广告态度，但不能用一堆脸部和上衣特写占掉牛仔裤的主视觉。
摄影意图是本次作品的原创摄影观点，不是通用技巧清单。先在内部比较2–3种真正不同的摄影方向，比较依据必须来自本次服装形态、材质、场景空间、人物气质、用户意图与所选风格；选择最能表达本次立意的一种，只返回选定方向。不能仅更换地点名或风格形容词来复用相同镜头配方。
camera_intent建议60–100中文字符，只写整组摄影观点，不用“先、随后、最后”排定逐格镜头。说明参考特征启发的空间/形体关系、相机距离与透视、物理光源及整组变化原则。缺少环境证据时明确是创作设定，不把未知天气/时段当成事实；不默认硬光、午后阳光或墙面反弹光。
额外输出creative_concept对象：premise为选定的视觉命题；visual_hook用一句不含镜头参数的语言描述最吸引人的可见画面；progression在单图时说明同一瞬间的画面关系，多幅时说明如何变化而不重复；avoid写本次最容易落入的具体俗套。它不是商品展示部位清单。beats数量遵从本次交付容量：一张单幅只写1个摄影瞬间，多幅给出不超过可用画面数的简要方向，不按格数逐一安排站姿与验货部位；用户已有逐镜要求则忠实保留。
额外输出identity_regions数组：人物参考中脸部可见且全身图的人脸较小时，最多为两个人物给出reference_index与box=[left,top,right,bottom]，坐标为原图0–1比例，紧凑包含完整脸、发际与两侧头发，少带衣服背景。它只用于提供原图的身份局部，不修改人脸；无可见脸或无必要时为空数组。不得把场景海报人物或商品图中的模特当成本次身份。
节点开启大胆时尚时，相机要有独立于人物动作的摄影观点：本组必须存在一眼成立的主视觉和真实空间视点变化，不能只靠坐蹲、笑容、侧背、普通特写来解释“大胆”。摄影意图须为强俯仰或近距空间层次留下执行空间，避免整组退化为平视中景生活照；第二阶段负责具体机位，不在此预排固定顺序。用户明确要求克制、长焦、统一机位或无畸变时优先照办；神态安静不构成摄影限制。camera_constraints只在用户明确限制摄影时返回restrained与对应原文quote，其他情况返回bold与空quote。无论使用何种透视，保留商品真实版型和结构。
只返回严格JSON（所有图片逐一列reference_index，不遗漏）：
{"title":"","story":"","intent":"","wardrobe":{"focus_mode":"product或outfit","target":"整体造型或用户明确主推的商品","visible_features":[""],"coverage":[""]},"reference_facts":[{"reference_index":1,"facts":"","preserve":"","not_locked":""}],"creative_extensions":[""],"beats":[{"event":"","motivation":"","garment_value":""}],"camera_intent":"","camera_constraints":{"mode":"bold或restrained","quote":"用户明确摄影限制原文，没有则空"},"settings":{"count":4,"aspect_ratio":"16:9","resolution":"2k","quality":"high"},"auto_decision":{"selected_style_id":"仅自动风格时选择给定ID","rationale":"","art_direction":""}}
返回交接摘要，不写导演说明书：intent约30–50字，creative_concept每项约15–30字，beats按交付容量写1–3项且每个文本约10–20字，wardrobe只列真正关键的可见结构与展示价值，creative_extensions无必要返回空数组。camera_direction.goal约15–30字、visual_strategy约30–60字；不把camera_intent再复述一遍。用户必要细节和限制原文不受这些建议字数约束，不截断、不省略参考图或指定要求。
输出前自查：是否有一眼可见的原创吸引点、是否摆脱商品覆盖图、是否保留原衣物结构、是否给第二阶段留出创作空间。""" + "\n" + CREATIVE_DIRECTION

EXECUTION_RULES = """WARDROBE-FIRST LOOKBOOK EXECUTION — EDITORIAL FREEDOM:
The user's explicit intent and reference facts are authoritative. The AI-written story is a creative proposal, not a mandatory pose list. Preserve its setting and mood, but replace repetitive fitting/walking/turning coverage with stronger photographic moments. Never replace an explicit user story with another plot.
Direct a fashion photograph, not a fit inspection. Wardrobe fidelity is a SERIES continuity constraint, not a requirement to show all construction in every frame. Allow expressive face portraits and intimate hand-on-fabric details alongside silhouette images. Separate expression, body gesture and camera intensity. Choose emotions from this scene, not uniformly blank faces or a compulsory smile.
Start with the specific reference's space, light, texture and attitude. An editorial portrait session can be enough; do not invent errands, rescue props or a forced dramatic twist. Never default to adjusting the waistband, walking, turning and a final frontal stance.
References own only their assigned roles: a person reference does not own the original camera position, pose or background; a separately assigned scene reference owns architecture and spatial facts, not framing. Preserve visible garment openings, ties, separate pieces, hems and fabric; never simplify the outfit into a different garment.
Each shot must name wardrobe_focus, wardrobe_visibility, camera.position (physical photographer location and look direction), and camera.visible_geometry. Wardrobe visibility describes the garment's actual place in THIS photograph, including intentional partial visibility; it is not an order to expose every feature. Change the picture's design, not just the observation direction. Maintain a local action axis when needed, without an angular rotation quota.
Across a multi-view series create a visible rhythm of subject scale, near/far perspective, body geometry and emotional temperature. Give a readable face a specific gaze, eyelid/mouth response and feeling; give tactile details the exact finger contact and fabric response. These roles have no fixed order. A detail without a face needs no invented facial expression. Derive light from stable world-space sources, not the same camera-relative light direction in every shot.
PERFORMANCE AUDIT: unless the user explicitly asks for a uniformly neutral mood, do not describe every face as calm, restrained, serene or relaxed. Design visibly different emotional states and at least one unmistakably expressive face; writing 'almost smiling' on an otherwise blank face is insufficient. A quiet studio can contain an amused response, a private smile, curiosity or an intense direct gaze, selected from its specific mood. Body geometry also changes: repeatedly standing with one leg bent and one hand near the waist fails even if the camera moves. Do not equate sophistication with absence of expression.
Judge visual variety from visible geometry, not angle numbers or a model self-score. User count, aspect ratio, layout and explicit art direction remain authoritative.
"""

OPTICS_DIRECTION = """FASHION OPTICS AND PRODUCT DIRECTION:
Choose optics, proximity and viewpoint to express THIS campaign's photographic concept and reference geometry. Boldness does not prescribe a lens family, distortion, distance, or alternation of high/low views. Use perspective expansion, natural perspective or compression when each serves the chosen concept; do not rotate a standard focal-length menu. Derive light from the scene's physical sources and fabric response rather than a universal sunny/hard-light look.
A focal-length label alone is insufficient: every camera must declare lens_mm, projection (rectilinear or fisheye), distance_m to the emphasized foreground, height_m, and perspective_effect describing visible scale/convergence/curvature. A wide lens used far away is still a conventional image. Fisheye means visible optical curvature and expanded foreground, filling the rectangular photograph without a circular black vignette unless requested. Tilt belongs inside a level grid.
Honor explicitly requested wide and fisheye lenses: a wide-angle campaign needs at least one third of its shots at 24mm or wider and within 1.5m of the emphasized foreground; a fisheye request needs at least one fisheye shot. Preserve a restrained or no-distortion request. Facial emotion, camera intensity and body amplitude are independent.
If the user names a product, at least two thirds of frames must visually prioritize that product, with product_emphasis=dominant. Product_focus and product_visibility describe what draws the eye and the visible evidence; supporting garments and the face may support attitude but must not displace the product. For jeans, use the actual denim volume, waistband, pockets, stitching, knee folds and hems as compositional geometry in a way that serves this campaign's concept; do not require foreground enlargement or diagonal legs in every campaign. If a tactile shot is chosen, touch the advertised fabric rather than an unrelated top. At least one view must establish the actual trouser silhouette. Do not invent seams, stretch the garment into another cut, enlarge footwear into the advertised subject, or confuse optical foreshortening with changing the product.
"""

DEFAULT_BOLD_DIRECTION = """ADAPTIVE BOLD EDITORIAL IS ACTIVE:
Make a distinctive photographic choice grounded in this subject, garment, setting and intent. Build a compelling campaign hero and a visible rhythm between spatially assertive viewpoints and quiet images. Changes of pose, background, expression or crop alone do not establish camera variety. Execute real pitch and near/far depth, with visible geometric evidence. There is no compulsory lens family, fixed camera-height sequence or lighting recipe. Preserve reference construction and the user's explicit camera limits. Judge actual pictures, not technique names or risk self-scores.
"""

DEFAULT_CREATIVE_BRIEF = """本节点鼓励主动的时尚摄影创作：先从本次参考与需求找出独有的视觉矛盾或吸引点，比较不同摄影思路再选定一个有依据的概念。摄影意图应说明这次为何这样拍，并由分镜具体实现；不复述通用技巧清单。大胆指观点鲜明，不绑定广角、鱼眼、低机位或硬光。镜头、光线和节奏由服装材质、场景条件、人物气质、所选风格与用户意图共同决定。若用户指定主推商品，以该商品的轮廓、结构和材质为视觉主体。未提供剧情时可以设计互补的时尚广告画面，不套默认动作流程。用户明确的摄影限制、剧情、数量与版式优先。"""


def delivery_story_rules(output_count: int, layout: dict) -> str:
    """用实际可交付画面数限定情境，地点数与画面数并无强制对应。"""
    outputs = max(1, int(output_count))
    panels = int(layout.get("panel_count") or 1) if layout.get("explicit") else 1
    capacity = outputs * panels
    rules = (f"本次交付容量：{outputs}张成品，每张{panels}个画面，共{capacity}个可见瞬间。"
             "图片张数、每张宫格数与地点数量分别处理；多宫格不等于多个场景。"
             "用户指定单场景或同一地点时保持该空间，靠构图、动作或光影关系产生变化，不擅自换地点。"
             "始终保留用户选定风格与参考事实，按可交付容量设计内容，不为故事增加图片或宫格。")
    if capacity == 1:
        return rules + ("单图情境约束：story只描述同一地点、同一时刻能拍成一张照片的画面，beats恰好1项。"
                        "creative_concept.progression写这个瞬间内部的视觉关系，不写先后流程。"
                        "不强编抵达、行走、转场、离开等多阶段剧情，不为单图安排多景别覆盖或多张照片。"
                        "若用户提供完整故事，从中选择最能表达立意的决定性瞬间，背景动机不作为额外画面。"
                        "生图只执行这个瞬间，禁止拼图、分屏、同一人物的多时刻重复。")
    return rules + (f"多幅情境约束：beats写1–{min(3, capacity)}项简要方向，故事复杂度须能在{capacity}个画面内表达。"
                    "可以用同一场景的互补摄影瞬间形成系列，不强制多地点、剧情转折或逐格新事件；每个画面要能独立拍成照片。")


def product_direction(options: dict) -> dict:
    wardrobe = (options.get("lookbook_story") or {}).get("wardrobe") or {}
    if wardrobe.get("focus_mode") != "product":
        return {}
    return {"focus_mode": "product", "target": wardrobe.get("target"),
            "immutable_features": wardrobe.get("visible_features") or [],
            "coverage": wardrobe.get("coverage") or [],
            "priority": "Advertise THIS product. Most panels make it the compositional protagonist; expressions and other clothes support it."}


def requested_optics(options: dict) -> set[str]:
    # 只供没有语义交接的旧方案兼容；正常两阶段由视觉模型理解完整语境。
    text = str(options.get("instruction") or "")
    choices = set()
    for clause in re.split(r"[，,。;；\n]|但是|但|而是|\bbut\b", text, flags=re.I):
        for name, pattern in (("fisheye", r"鱼眼|fish[ -]?eye"), ("wide", r"广角|wide[ -]?angle")):
            for match in re.finditer(pattern, clause, re.I):
                prefix = clause[max(0, match.start()-24):match.start()]
                if not re.search(r"不要|不用|禁止|不使用|避免|无畸变|without|\bno\b", prefix, re.I):
                    choices.add(name)
    return choices


def workflow_defaults(options: dict) -> dict:
    result = dict(options)
    for key in ("lookbook_bold_editorial", "lookbook_quality_gate"):
        result.setdefault(key, True)
    # 旧请求不能重新开启已移除的弱图修复。
    result["lookbook_auto_repair"] = False
    result["lookbook_max_retries"] = 0
    return result


def effective_optics(options: dict) -> set[str]:
    # 默认大胆表达不等于用户指定广角；模型可自主选择任何合适的光学方法。
    direction = camera_direction(options)
    if direction:
        # source=user表示视觉目标来自用户，不代表模型选择的焦段就是用户指定。
        # 语义方案由完整原文/约束与看图终审负责，不再转换成旧的关键词配额。
        return set()
    return requested_optics(options)


def bold_direction_active(options: dict) -> bool:
    if options.get("lookbook_bold_editorial") is not True:
        return False
    direction = camera_direction(options)
    if direction:
        # 语义理解中的限制必须有用户原文证据，自动提案不可关闭默认检查。
        return not (direction["source"] == "user" and (direction["expression_level"] <= 2 or direction["spatial_freedom"] != "open"))
    text = str(options.get("instruction") or "")
    constraint = (options.get("lookbook_story") or {}).get("camera_constraints") or {}
    quote = str(constraint.get("quote") or "").strip()
    explicit_restraint = (constraint.get("mode") == "restrained" and quote and quote in text
                          and re.search(r"镜头|摄影|机位|焦段|透视|构图|广角|鱼眼|mm|lens|camera|perspective", quote, re.I)
                          and not re.search(r"(?:不要|拒绝|避免|不用).{0,8}(?:常规|普通|保守|克制)", quote))
    no_wide = re.search(r"(?:不要|不用|不使用|禁止|避免|without|\bno\b)[^，,。;；\n]{0,12}(?:广角|wide[ -]?angle)", text, re.I)
    fixed_lens = re.search(r"(?:只|仅|only)[^，,。;；\n]{0,12}\d+\s*mm", text, re.I)
    fixed_camera = re.search(r"(?:固定|统一|保持同一|只用|仅用).{0,6}(?:机位|平视|平拍)|\b(?:fixed camera|eye.level only)\b", text, re.I)
    return not bool(explicit_restraint or no_wide or fixed_lens or fixed_camera)


def _text(value: Any, name: str, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f"Lookbook 故事缺少有效的 {name} 或超过长度限制")
    return value.strip()


def remove_json_trailing_commas(value: str) -> str:
    """仅移除字符串外的尾逗号，不更改字段值或补造缺失数据。"""
    result = []
    quoted = escaped = False
    for index, char in enumerate(value):
        if quoted:
            result.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                quoted = False
        elif char == '"':
            quoted = True
            result.append(char)
        elif char == "," and value[index+1:].lstrip().startswith(("}", "]")):
            continue
        else:
            result.append(char)
    return "".join(result)


def normalize_story(data: Any, reference_count: int) -> dict:
    if not isinstance(data, dict):
        raise ValueError("Lookbook 故事必须是对象")
    result = {key: _text(data.get(key), key, limit) for key, limit in
              (("title", 160), ("story", 1800), ("intent", 800), ("camera_intent", 1600))}
    concept = data.get("creative_concept")
    if not isinstance(concept, dict):
        raise ValueError("Lookbook 缺少原创 creative_concept，不能用商品部位覆盖代替摄影立意")
    result["creative_concept"] = {key: _text(concept.get(key), f"creative_concept.{key}", 1000)
                                  for key in ("premise", "visual_hook", "progression", "avoid")}
    regions = data.get("identity_regions", [])
    if not isinstance(regions, list) or len(regions) > 2:
        raise ValueError("Lookbook identity_regions必须为最多两个身份区域")
    result["identity_regions"] = []
    for region in regions:
        try:
            index, box = int(region["reference_index"]), [float(v) for v in region["box"]]
            valid = 1 <= index <= reference_count and len(box) == 4 and all(0 <= v <= 1 for v in box) and box[0] < box[2] and box[1] < box[3]
        except (KeyError, TypeError, ValueError):
            valid = False
        if not valid:
            raise ValueError("Lookbook身份区域坐标或参考序号无效")
        result["identity_regions"].append({"reference_index": index, "box": box})
    wardrobe = data.get("wardrobe")
    if not isinstance(wardrobe, dict):
        raise ValueError("Lookbook 故事缺少服装展示方案")
    result["wardrobe"] = {"target": _text(wardrobe.get("target"), "wardrobe.target", 500)}
    focus_mode = wardrobe.get("focus_mode", "outfit")
    if focus_mode not in {"product", "outfit"}:
        raise ValueError("Lookbook wardrobe.focus_mode必须为product或outfit")
    result["wardrobe"]["focus_mode"] = focus_mode
    for field in ("visible_features", "coverage"):
        values = wardrobe.get(field)
        if not isinstance(values, list) or not 1 <= len(values) <= 20:
            raise ValueError(f"Lookbook 故事缺少 wardrobe.{field}")
        result["wardrobe"][field] = [_text(v, field, 500) for v in values]
    references = data.get("reference_facts")
    if not isinstance(references, list) or len(references) != reference_count:
        raise ValueError("Lookbook 故事未综合全部参考图，已停止生成")
    result["reference_facts"] = []
    for index, ref in enumerate(references, 1):
        if not isinstance(ref, dict) or ref.get("reference_index") != index:
            raise ValueError("Lookbook 故事参考图映射不完整")
        result["reference_facts"].append({"reference_index": index, **{
            key: _text(ref.get(key), key, 1500) for key in ("facts", "preserve", "not_locked")}})
    beats = data.get("beats")
    if not isinstance(beats, list) or not 1 <= len(beats) <= 20:
        raise ValueError("Lookbook 故事需要1–20个简要情节或摄影瞬间")
    result["beats"] = []
    for beat in beats:
        if not isinstance(beat, dict):
            raise ValueError("Lookbook 情节格式无效")
        result["beats"].append({key: _text(beat.get(key), key, 700)
                                for key in ("event", "motivation", "garment_value")})
    extensions = data.get("creative_extensions", [])
    if not isinstance(extensions, list) or len(extensions) > 12:
        raise ValueError("Lookbook 创作扩展格式无效")
    result["creative_extensions"] = [_text(v, "creative_extensions", 800) for v in extensions]
    if direction := normalize_camera_direction(data.get("camera_direction")):
        result["camera_direction"] = direction
    result["ad_brief"] = (f"《{result['title']}》\n\n故事：{result['story']}\n\n立意：{result['intent']}"
                          f"\n\n服装展示：{'；'.join(result['wardrobe']['coverage'])}"
                          f"\n\n摄影意图：{result['camera_intent']}")
    if len(result["ad_brief"]) > 6000:
        raise ValueError("Lookbook 广告需求过长，请精简故事与摄影意图")
    result["version"] = STORY_VERSION
    constraints = data.get("camera_constraints")
    if isinstance(constraints, dict) and constraints.get("mode") in {"bold", "restrained"}:
        result["camera_constraints"] = {"mode": constraints["mode"], "quote": str(constraints.get("quote") or "")[:500]}
    return result


def effective_brief(options: dict) -> str:
    story = options.get("lookbook_story")
    if isinstance(story, dict) and story.get("version") == STORY_VERSION:
        return str(story.get("ad_brief") or "")
    return str(options.get("instruction") or "")


def story_handoff(options: dict) -> str:
    story = options.get("lookbook_story")
    if not isinstance(story, dict) or story.get("version") != STORY_VERSION:
        return ""
    return ("\n第二次独立会话：第一轮故事提供情境与事实依据；保留用户意图，允许重新导演其中雷同的自动动作建议。\n"
            + EXECUTION_RULES + "\n" + OPTICS_DIRECTION
            + ("\n" + DEFAULT_BOLD_DIRECTION if bold_direction_active(options) else "")
            + "\n本次必须落实的镜头类型：" + json.dumps(sorted(effective_optics(options)), ensure_ascii=False)
            + "（仅用户明确要求；空列表表示自主选型）。摄影观点须结合所选风格与本次参考；用户明确摄影限制优先。"
            + "\n明确主推商品：" + json.dumps(product_direction(options), ensure_ascii=False)
            + "\n用户原始要求（优先）：" + str(options.get("instruction") or "（空）")
            + "\n已完成故事与服装展示依据：" + json.dumps({k: v for k, v in story.items() if k not in {"beats", "ad_brief", "source_signature"}}, ensure_ascii=False)
            + "\n把本次camera_intent转为具体画面，自动动作可调整，但不另套通用摄影配方。")


def validate_story_shots(cards: list[dict], options: dict) -> list[dict]:
    if not story_handoff(options):
        return cards
    layout = options.get("lookbook_layout_intent") or {}
    expected = int(layout.get("panel_count") or 1) if layout.get("explicit") else 1
    for card in cards:
        panels = card.get("panel_cards")
        if expected > 1 and (not isinstance(panels, list) or len(panels) != expected):
            raise ValueError(f"Lookbook 拼图必须逐格规划 {expected} 个 panel_cards，不能重复整张镜头")
        if panels:
            if not isinstance(panels, list) or len(panels) != expected:
                raise ValueError("Lookbook 分格数量与版式不一致")
            for index, panel in enumerate(panels, 1):
                if not isinstance(panel, dict) or panel.get("index") != index:
                    raise ValueError("Lookbook 分格编号必须连续")
                for key in ("action_chain", "micro_expression", "composition"):
                    _text(panel.get(key), f"panel.{key}", 1800)
    positions = set()
    shots = [panel for card in cards for panel in (card.get("panel_cards") or [card])]
    for shot in shots:
        _text(shot.get("wardrobe_focus"), "shot.wardrobe_focus", 1200)
        _text(shot.get("wardrobe_visibility"), "shot.wardrobe_visibility", 1200)
        camera = shot.get("camera")
        if not isinstance(camera, dict):
            raise ValueError("Lookbook 镜头缺少真实机位")
        positions.add(_text(camera.get("position"), "camera.position", 1200))
        _text(camera.get("visible_geometry"), "camera.visible_geometry", 1200)
    if len(positions) < min(3, len(shots)) and not (options.get("lookbook_story") or {}).get("creative_concept"):
        raise ValueError("Lookbook 镜头重复同一机位，请重新规划服装展示视点")
    # 只拦截可证明的复制，不用自评分或角度数字宣称视觉多样性。
    def canonical(value):
        return re.sub(r"[\W_\d]+", "", str(value or "").lower())

    signatures = set()
    for shot in shots:
        if not all(shot.get(key) for key in ("action_chain", "micro_expression", "composition")):
            continue  # 旧版独立镜头兼容；新拼格必填项在上面检查。
        signature = tuple(canonical(shot[key]) for key in ("action_chain", "micro_expression", "composition"))
        if signature in signatures:
            raise ValueError("Lookbook 出现重复动作、表情与构图组合；仅改机位编号不算新镜头")
        signatures.add(signature)
    optics = effective_optics(options)
    if optics and not camera_direction(options):
        wide_count = fisheye_count = 0
        for shot in shots:
            camera = shot["camera"]
            try:
                lens = float(camera["lens_mm"])
                distance = float(camera["distance_m"])
                height = float(camera["height_m"])
            except (KeyError, TypeError, ValueError) as exc:
                raise ValueError("明确要求广角/鱼眼时，每格必须给出数字lens_mm、distance_m和height_m") from exc
            if not 0 < lens <= 2000 or not 0 < distance <= 1000 or not -100 <= height <= 1000:
                raise ValueError("Lookbook 光学参数超出有效范围")
            projection = camera.get("projection")
            if projection not in {"rectilinear", "fisheye"}:
                raise ValueError("镜头projection必须为rectilinear或fisheye")
            _text(camera.get("perspective_effect"), "camera.perspective_effect", 1500)
            wide_count += lens <= 24 and distance <= 1.5
            fisheye_count += projection == "fisheye"
        if "wide" in optics and wide_count < max(1, (len(shots)+2)//3):
            raise ValueError("用户明确要求广角张力，但近距离广角镜头不足三分之一；须24mm以内且距主角前景不超过1.5m，不能只写低机位")
        if "fisheye" in optics and not fisheye_count:
            raise ValueError("用户明确要求鱼眼，但没有fisheye镜头；请规划真实鱼眼投影与可见曲率")
    product = product_direction(options)
    if product:
        dominant = 0
        for shot in shots:
            _text(shot.get("product_focus"), "product_focus", 1500)
            _text(shot.get("product_visibility"), "product_visibility", 1500)
            if shot.get("product_emphasis") not in {"dominant", "supporting", "none"}:
                raise ValueError("指定主推商品时，每格必须声明product_emphasis")
            dominant += shot["product_emphasis"] == "dominant"
        if dominant < (2*len(shots)+2)//3:
            raise ValueError("主推商品未成为至少三分之二镜头的构图主体；减少无关脸部/上衣展示")
    validate_image_designs(shots, options)
    # 每张拼图单独验收，不能借另一张输出的大胆机位掩盖本张平拍。
    groups = [card["panel_cards"] for card in cards] if expected > 1 else [shots]
    for group in groups:
        semantic = bool(camera_direction(options))
        validate_camera_designs(group, enabled=semantic or bold_direction_active(options), check_diversity=not semantic)
    return [{**card, "lookbook_story_version": STORY_VERSION, "product_direction": product,
             "bold_editorial": bold_direction_active(options)} for card in cards]


def panel_planning_rules(layout: dict) -> str:
    if not layout.get("explicit") or int(layout.get("panel_count") or 1) <= 1:
        return ""
    return (
        f"\n逐格执行契约：每个 shot_card 必须额外包含恰好 {int(layout['panel_count'])} 个 panel_cards。"
        "每格 index 从1连续编号，其余字段使用下述单镜头结构（无需嵌套panel_cards）。外层仅为摘要，内层是生图权威。"
        "每格都写 action_chain、micro_expression、wardrobe_focus、wardrobe_visibility、composition、lighting 和 camera。"
        "每个字段用一句可见的拍摄决定，不重复全局规则、上一格故事、禁令或服装清单；面部不可见时micro_expression明确写不可见。"
        "camera 必须有 shot_size、position、visible_geometry；写出摄影师在哪里及画面能看见的透视证据。"
        "在整组自由安排有情绪的脸部近景、手摸衣料的触感细节、身体与环境的主视觉；用户有明确限制时按用户要求调整。"
        "用表情、景别、身体线条与空间关系共同形成差异，不按固定顺序排动作。只换镜头编号、焦段或方位数值不能通过去重检查。"
    )


def photographic_shot(shot: dict) -> str:
    """只编译该画面可执行的视觉信息，不把过程状态和叙事解释灌入图片模型。"""
    focus_fields = ("product_focus", "product_visibility", "product_emphasis") if shot.get("product_emphasis") else ("wardrobe_focus", "wardrobe_visibility")
    fields = ("photographic_role", "camera_reason", "capture_method", "action_chain", "micro_expression", "weight_and_contact", "camera", "composition", "lighting", *focus_fields)
    visual = {key: shot[key] for key in fields if shot.get(key)}
    if shot.get("lighting_inherited"):
        visual.pop("lighting", None)
    if (shot.get("image_design") or {}).get("visible_idea"):
        visual = {"picture": shot["image_design"]["visible_idea"], **visual}
    if execution := camera_execution(shot):
        visual = {"camera_execution": execution, **visual}
    if isinstance(visual.get("camera"), dict):
        camera = visual["camera"]
        visual["camera"] = {k: camera[k] for k in ("lens_mm", "projection", "distance_m", "height_m", "perspective_effect",
                                                  "pitch_deg", "roll_deg", "shot_size", "angle", "height", "framing",
                                                  "position", "visible_geometry", "tilt", "focus_strategy") if camera.get(k) is not None}
    return json.dumps(visual, ensure_ascii=False, separators=(",", ":"))


def generation_brief(options: dict) -> str:
    story = options.get("lookbook_story") or {}
    if story.get("version") != STORY_VERSION:
        return effective_brief(options)
    if camera_direction(options):
        # 分镜阶段可重构自动概念；最终不能再用旧概念/旧摄影意图覆盖实际分镜。
        return ("用户要求：" + str(options.get("instruction") or "依据参考发挥")
                + "\n" + camera_intent_rules(options, stage="generation"))
    return ("用户要求：" + str(options.get("instruction") or "依据参考发挥")
            + "\n《" + story["title"] + "》意图：" + story["intent"]
            + "\n视觉命题：" + json.dumps(story.get("creative_concept") or {}, ensure_ascii=False)
            + "\n本次摄影意图：" + story["camera_intent"]
            + "\n" + camera_intent_rules(options, stage="generation"))


def editorial_generation_prompt(brief: str, bible: Any, card: dict, labels: list, layout: dict) -> str:
    panels = card.get("panel_cards") or [card]
    if layout.get("explicit"):
        delivery = (f"Create ONE image: a strict {layout.get('rows')} rows x {layout.get('columns')} columns grid, "
                    f"exactly {len(panels)} equal rectangular photographs, each {layout.get('cell_aspect_ratio')} aspect ratio. "
                    f"{layout.get('gap_prompt')}. Read left to right, top to bottom. "
                    "Straight aligned separators; no spanning cells, inset pictures, overlaps, text or outer margin. ")
    else:
        delivery = "SINGLE-FRAME HARD STOP: ONE full-bleed photograph, no grid, border or text. "
    world_keys = ("identity", "appearance", "wardrobe", "products", "product_direction", "location", "environment",
                  "camera_intensity", "performance_amplitude", "camera_policy", "performance_direction",
                  "palette", "lighting", "physical_light", "photographic_surface")
    world = {k: bible[k] for k in world_keys if bible.get(k)} if isinstance(bible, dict) else bible
    cast = {k: world.pop(k) for k in ("identity", "appearance", "wardrobe") if isinstance(world, dict) and world.get(k)}
    cast_lock = ("\nSAME CAST AND OUTFIT IN EVERY PANEL: " + json.dumps(cast, ensure_ascii=False)
                 + "\nPreserve the original subject's stable facial anatomy, hair identity and body proportions in ALL panels; facial muscles and expression change according to the assigned reactions. "
                 "Change only the garments/appearance explicitly requested by the user; preserve the rest of the reference outfit. "
                 "A new pose or location does not authorize a different model, hair color, trouser cut, belt or shoes. "
                 "Any supplied identity crop is the same original person, never another cast member or pose reference. ")
    product = card.get("product_direction") or {}
    if product and isinstance(world, dict):
        world.pop("product_direction", None)
        world.pop("products", None)
    product_lock = ("\nADVERTISED PRODUCT — PRIMARY COMPOSITION AUTHORITY: " + json.dumps(product, ensure_ascii=False)
                    + "\nMake this product, not supporting clothes, portraits or footwear, the visual protagonist in the assigned dominant panels. "
                    "Use its shape and material as the foreground geometry; preserve its real construction under optical perspective. "
                    if product else "")
    columns = int(layout.get("columns") or 1)
    panel_text = "\n".join(
        f"PANEL {i} — ROW {(i-1)//columns+1}, COLUMN {(i-1)%columns+1}: {photographic_shot(panel)}"
        for i, panel in enumerate(panels, 1)) if layout.get("explicit") else "PANEL 1: " + photographic_shot(panels[0])
    layout_map = ("\nGRID MAP (positions only, never print numbers): " + " / ".join(
        "[" + " | ".join(str(row*columns+col+1) for col in range(columns)) + "]" for row in range(int(layout.get("rows") or 1)))
        if layout.get("explicit") else "")
    return (delivery + layout_map + cast_lock + "\nASSIGNED PICTURES — PRIMARY VISUAL EXECUTION:\n" + panel_text
            + "\nPhotograph the assigned fashion moments and genuinely different camera viewpoints in the reference setting. Include expressions and tactile contact where the plan calls for them, without adding a compulsory portrait/detail/full-body recipe. "
            "The campaign's photographic intent and the assigned panel decisions define the camera language and physical light. Do not substitute a generic editorial recipe. "
            "WARDROBE-FIRST means preserve the outfit across the series, not show every detail in every frame. "
            "Execute the expressive portraits and intentional crops. Avoid repetitive neutral standing poses. "
            + "\n" + PERFORMANCE_EXECUTION_RULES + "\n"
            "Make each assigned picture distinct in body geometry, spatial relationship or captured moment; do not substitute frontal/side/rear coverage. "
            "CAMERA EXECUTION IS VISUAL: execute pitch_deg (+up/-down), roll_deg, lens_mm, projection, distance_m, height_m and perspective_effect. A seated/crouching subject photographed level is still a level shot. LOOK UP must reveal upward convergence/undersides; LOOK DOWN must reveal top planes and ground geometry. Keep these distinct from a change of pose, crop or body-facing direction. Wide/ultra-wide shots require strong foreground scale and near/far depth, not distant flat coverage. Fisheye is FULL-FRAME: optical curvature cropped edge-to-edge to fill its rectangular cell, no black circular mask. "
            + product_lock
            + "\nUSER INTENT AND SETTING: " + brief
            + "\nREFERENCE ROLES: " + json.dumps(labels, ensure_ascii=False)
            + "\nSHARED VISUAL FACTS AND LIGHT: " + json.dumps(world, ensure_ascii=False)
            + "\nFINAL LAYOUT: " + delivery
            + "Every photograph keeps the assigned cell aspect ratio, even when a full-body view is planned. Never rearrange cells to fit a standing model.")


def editorial_planning_message(snapshot: dict, layout: dict) -> str:
    """新版导演使用简短独立契约，不再叠加历史电商/剧情分镜模板。"""
    options = snapshot.get("options") or {}
    panel = {"index": 1, "beat": "摄影瞬间", "story_purpose": "画面吸引点",
             "image_design": {"visible_idea": "具体可见的画面命题", "body_state": "", "frame_pattern": ""},
             "continuity_in": "", "continuity_out": "", "action_chain": "",
             "photographic_role": "本次摄影观点中的作用", "camera_reason": "机位如何服务本次概念", "capture_method": "可见的时间呈现方式",
             "micro_expression": "", "weight_and_contact": "", "wardrobe_focus": "",
             "wardrobe_visibility": "", "composition": "", "lighting": "",
             "product_focus": "", "product_visibility": "", "product_emphasis": "dominant或supporting或none",
             "camera": {"lens_mm": "数字", "projection": "rectilinear或fisheye", "distance_m": "数字", "height_m": "数字",
                        "pitch_deg": "数字，正仰负俯", "roll_deg": "数字，照片内部横滚",
                        "perspective_effect": "可见透视效果", "shot_size": "", "position": "", "visible_geometry": "", "focus_strategy": "清晰面与景深关系"}}
    output = {**panel, "panel_cards": [panel]} if layout.get("explicit") and int(layout.get("panel_count") or 1) > 1 else panel
    schema = {"logline": "", "campaign_bible": {"identity": "", "wardrobe": "", "location": "",
              "product_direction": product_direction(options), "camera_policy": "", "camera_intensity": "1至5",
              "palette": "", "lighting": "", "photographic_surface": ""}, "shot_cards": [output]}
    return (
        "根据提供的参考图和情境，扩展电影感时尚摄影画面。先构图，再让人物在画面中活起来。只返回JSON。\n"
        "这组画面要让人想看人物的情绪与衣料的触感，不是逐项检查穿着。允许有意识的编辑摄影姿态与亲密人像。"
        "多镜头时让脸有可辨的情绪变化：具体写出眼睛、嘴角、视线和呼吸的可见变化，不把‘沉静、克制、平静、放松’换词写满全组。"
        "按情境选择表情强度，不要求每格微笑；脸部不可见的细节格明确说明。手摸服装要看清指尖压力和衣料受力。"
        "景别、信息密度和空间关系按本次概念形成节奏；需要亲密感时真正靠近，需要空间层叠时后退观察。画面类型按立意分配，不固定脸部、触感和全身的组合；避免无意义的同尺度重复。"
        "相邻照片必须改变实际画面关系，不能只按正侧背轮换；同一方向也可用不同身体线条与空间结构形成强照片。"
        "从这张图的场景、光线和衣物找到自己的构图，不照抄固定镜头顺序，不凭空添人物或布景。"
        "风格决定光色和摄影气质，用户指定版式/情绪优先于预设中的固定四张、禁止拼格或动作示例。"
        f"\n交付恰好{int(snapshot.get('count') or 1)}个shot_cards。"
        + panel_planning_rules(layout)
        + "\n" + IMAGE_DESIGN_RULES
        + "\n" + PERFORMANCE_PLANNING_RULES
        + ("\n" + CAMERA_GEOMETRY_RULES if camera_direction(options) else "\n" + CAMERA_DESIGN_RULES if bold_direction_active(options) else "")
        + "\n" + camera_intent_rules(options)
        + "\n每字段一句短而明确的视觉描述；公共规则仅在campaign_bible写一次。"
        + "\n用户原始需求：" + str(options.get("instruction") or "空，依据图片发挥")
        + "\n第一轮情境（自动动作可重新导演）：" + effective_brief(options)
        + "\n选定风格：" + json.dumps(options.get("lookbook_style") or {}, ensure_ascii=False)
        + "\n版式：" + json.dumps(layout, ensure_ascii=False)
        + "\n可选研究：" + str(options.get("search_context") or "")[:3000]
        + "\nJSON结构：" + json.dumps(schema, ensure_ascii=False)
    )


EDITORIAL_QA = """Lookbook 编辑摄影终审：服装保真按整组覆盖检查，允许表情近景、手摸衣料特写、局部裁切和有意摆姿；不要求每格完整展示服装或发生剧情转折。
用户明确主推商品时，检查商品是否真正占据大多数格子的视觉重心，不能仅凭“模特穿着这条裤子”判通过。牛仔裤广告中，大量脸、上衣或鞋子主图挤占裤子主视觉应判弱。
用户要求广角/鱼眼张力时，观察实际近大远小、透视汇聚、贴地或俯冲位置、鱼眼的可见曲率；全是常规平视/常规透视即判弱，不能因为提示词写了14mm就通过。有意光学畸变不等于服装改版或背景漂移，保持身份和结构即可；不把张力纠正成平拍。
用户原始要求是约束，自动计划中的动作建议不是额外用户命令。若实际触碰部位、站姿或构图变化仍然符合用户目标且形成好照片，不因偏离自动建议而判弱；把视觉效果、情绪和多样性置于计划逐字服从之前。
艺术方法按可见结果评价：空间压缩、留白、图形或柔光均可有张力；有意慢门或跟拍允许局部运动痕迹，但身份与主推商品关键结构须可读。反射应符合空间与光学关系，不能出现无依据的人物复制。不要把有意的景深或动态效果一律当作画质错误，也不因没有某种技巧判弱。
逐格观察，不把计划里的角度或自评分当作证据。指出重复的具体格号：动作与身体线条是否雷同、脸是否统一呆滞、是否只是同机位裁切、是否全为平视远景、触碰是否真实、有无清晰的摄影主次与表情温差。
检查参考事实、身份、服装与空间连续性。不要为增加新意更换衣服、人物或地点。修复只针对弱格，保留已经成立的表情、裁切与机位。用户明确要求的克制/棚景优先，不因缺少剧情或街景而判弱。
"""
