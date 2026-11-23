"""复用第一轮视觉模型的语义理解；本地仅校验结构与用户证据，不按关键词选机位。"""
from __future__ import annotations

import json


CAMERA_INTERPRETATION_RULES = """理解整段用户需求与参考图的摄影意图，不按某个词套固定焦距或机位套餐。
用camera_direction简洁表达：goal为用户希望观众感到什么；expression_level为1克制至5激进；visual_strategy解释本次服装/空间如何产生这种效果；optics_intent为free/ultra_wide/wide/fisheye/natural/telephoto中最合适的一项，不是所有高强度都广角；spatial_freedom为open/limited/fixed。source=user仅用于用户确实表达了摄影要求，并在user_quote摘录对应原文；没有则source=adaptive、user_quote为空。
综合上下文中的愿望、否定、转折、程度与限定。比如“视觉冲击”可能来自近距尺度、陡俯仰、压缩、图形或动态瞬间；结合本次参考选择，不固定镜头顺序。“超广”也可能要求安静的空间延展，不能自动升级到鱼眼和夸张脸。情绪优雅不等于相机保守。用户要更激进时，摄影观点和空间关系要实际升级，不能只把形容词写得更强。
constraints只记录用户明确限制，每项quote摘录原文，effect解释如何影响设计；自动故事和参考原机位不构成额外限制。摄影策略可以是创作判断，但不能伪称用户原话。这里只确定摄影观点，不预排逐格镜头。"""

CAMERA_DIRECTION_SCHEMA = {
    "goal": "本次希望观众感到的视觉效果",
    "expression_level": 4,
    "visual_strategy": "结合参考形态和空间的具体摄影观点，不列技巧菜单",
    "optics_intent": "free/ultra_wide/wide/fisheye/natural/telephoto",
    "spatial_freedom": "open/limited/fixed",
    "source": "user/adaptive", "user_quote": "相关用户原文，无则空",
    "constraints": [{"quote": "用户限制原文", "effect": "对设计的实际影响"}],
}


def normalize_camera_direction(value) -> dict:
    if value is None:
        return {}  # 旧API与历史方案仍可读取；新请求会明确要求本字段。
    if not isinstance(value, dict):
        raise ValueError("camera_direction必须为对象")
    result = {}
    for key in ("goal", "visual_strategy"):
        text = value.get(key)
        if not isinstance(text, str) or not text.strip() or len(text) > 900:
            raise ValueError(f"camera_direction.{key}缺少有效摄影意图")
        result[key] = text.strip()
    level = value.get("expression_level")
    if isinstance(level, str) and level.strip() in {"1", "2", "3", "4", "5"}:
        level = int(level.strip())  # 上游JSON数字可能带引号，值不变，无须整轮返工。
    if type(level) is not int or not 1 <= level <= 5:
        raise ValueError("camera_direction.expression_level必须为1至5整数")
    result["expression_level"] = level
    for key, allowed in (("optics_intent", {"free", "ultra_wide", "wide", "fisheye", "natural", "telephoto"}),
                         ("spatial_freedom", {"open", "limited", "fixed"}), ("source", {"user", "adaptive"})):
        if value.get(key) not in allowed:
            raise ValueError(f"camera_direction.{key}无效")
        result[key] = value[key]
    quote = value.get("user_quote") or ""
    if not isinstance(quote, str) or len(quote) > 4000:
        raise ValueError("camera_direction.user_quote无效")
    result["user_quote"] = quote.strip()
    constraints = value.get("constraints") or []
    if not isinstance(constraints, list) or len(constraints) > 8:
        raise ValueError("camera_direction.constraints必须为最多8项的数组")
    result["constraints"] = []
    for item in constraints:
        if not isinstance(item, dict) or not all(isinstance(item.get(key), str) and item[key].strip() for key in ("quote", "effect")):
            raise ValueError("camera_direction.constraints缺少用户原话与执行影响")
        result["constraints"].append({key: item[key].strip()[:4000] for key in ("quote", "effect")})
    return result


def camera_direction(options: dict) -> dict:
    value = (options.get("lookbook_story") or {}).get("camera_direction")
    if not value:
        return {}
    result = normalize_camera_direction(value)
    text = str(options.get("instruction") or "")
    # 自动提案不冒充用户限制；是否激进由模型的上下文理解决定，不由词表触发。
    result["constraints"] = [item for item in result["constraints"] if item["quote"] in text]
    if result["source"] == "user" and not (result["user_quote"] and result["user_quote"] in text):
        result.update(source="adaptive", user_quote="", spatial_freedom="open")
    if result["spatial_freedom"] != "open" and not result["constraints"]:
        result["spatial_freedom"] = "open"
    return result


def camera_intent_rules(options: dict, *, stage: str = "plan") -> str:
    if stage == "story":
        return CAMERA_INTERPRETATION_RULES + "\n额外返回camera_direction：" + json.dumps(CAMERA_DIRECTION_SCHEMA, ensure_ascii=False, separators=(",", ":"))
    direction = camera_direction(options)
    if not direction:
        return ""
    if stage == "generation":
        limits = "；".join(item["effect"] for item in direction["constraints"])
        return ("本次摄影目标：" + direction["goal"] + "。摄影观点：" + direction["visual_strategy"]
                + ("。用户明确限制：" + limits if limits else "")
                + "。具体画面以本次逐格分镜为准，实际执行近远尺度与观看关系，不自动美化成常规平视人像。光学透视不等于改脸、改肢体或改衣服版型。")
    rules = ("本次摄影意图的语义交接：" + json.dumps(direction, ensure_ascii=False, separators=(",", ":"))
             + "。以上是结合原文与参考的创作提案，用户完整原文及明确限制始终优先；冲突时重新理解，不能机械执行标签。")
    if stage == "plan":
        rules += ("原文与本次goal是创作主线；前轮故事、creative_concept和camera_intent只是自动提案。"
                  "如果自动提案不足以回应用户目标，保留参考事实并重新导演画面架构，不要只给安全的既定画面补机位数字。")
        rules += ("把本次goal和visual_strategy转为每格真实机位、焦距、拍摄距离、俯仰和前后尺度，按概念选择而非套固定焦段/格号/数量套餐。"
                  "expression_level为4–5时给出有明显空间幅度和独立吸引力的主视觉，其他格形成节奏，不能只重复默认轻俯仰。"
                  "超广效果须交代前景靠近到何处、背景如何退远；指定压缩或克制则用相应方法。可将衣物靠近而让脸较远，保护身份与真实版型。")
        rules += ("在内部模拟整组实际照片：拿掉夸张/强烈等形容词，仅凭机位、距离和构图能否让观众感到goal？"
                  "如果仍只是在远处拍漂亮人像或小幅俯仰，就重新设计主视觉的空间幅度。不要为过数值检查而停在普通机位。只输出最终画面决定，不输出比较过程。")
        if direction["expression_level"] >= 4:
            rules += ("本次要求高强度摄影：允许相机进入近身空间、显著改变前后尺度或观看平面、让形体侵入画框并保留大胆裁切。"
                      "先比较一个安全取景与一个有鲜明摄影立场的画面，选择真正回应goal的一种，不默认温柔讨好的生活照。"
                      "脸自然可以通过脸与最近衣物处于不同深度实现，不应以保护脸为由把整台相机退回常规观察距离。"
                      "具体采用透视扩张、陡峭光轴、压缩或图形等哪种机制由本次意图决定，不能机械混用；非主视觉保留呼吸节奏。")
    elif stage == "qa":
        rules += ("根据实际图片评价是否回应用户追求的效果与强度，指出成立和不足的内部格号及可见几何证据；"
                  "不以计划参数、技巧名称、风险分或衣物保真代替视觉冲击。若要求扑面而来却仍全为普通远距人像，必须判弱；也不得把用户要的克制超广纠正成夸张鱼眼。")
    return rules
