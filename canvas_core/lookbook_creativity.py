"""检查可证明的系列构图重复；不替模型选择技巧，不依赖风险自评分。"""
from collections import Counter
import re


IMAGE_DESIGN_RULES = """先设计照片，后描述摄影参数。每格额外包含image_design：
visible_idea：一句具体可见的画面命题，说明身体、衣物、空间或瞬间之间有什么值得看的关系，不能只有正侧背或商品部位。
body_state：standing / seated / reclined / crouched / moving / airborne / fragment / face，按实际画面填写，不为通过校验虚报。
frame_pattern：centered / offset / occluded / layered / graphic / edge-crop，选最符合真实构图的一项。这是构图状态标注，不是必须各拍一种的技巧菜单。
与机位、action_chain和composition保持一致。立意可以安静，也可大胆；多格默认不允许多数格都用相同身体状态、相同画框结构和相同观察距离。换正侧背、镜头数字、表情措辞或风险自评分不能把相同设计变成新照片。
在内部逐格并排比较，合并重复的信息职责并重新设计弱格，保持同一概念。不要为了凑状态引入无关技巧或剧情。用户明确要求同姿势/同构图或克制对照时优先照办。
"""
BODY_STATES = {"standing", "seated", "reclined", "crouched", "moving", "airborne", "fragment", "face"}
FRAME_PATTERNS = {"centered", "offset", "occluded", "layered", "graphic", "edge-crop"}


def validate_image_designs(shots: list[dict], options: dict) -> None:
    if not (options.get("lookbook_story") or {}).get("creative_concept"):
        return
    groups = Counter()
    ideas = set()
    for index, shot in enumerate(shots, 1):
        design = shot.get("image_design")
        if not isinstance(design, dict):
            raise ValueError(f"镜头{index}缺少image_design，须先设计可见画面而非仅换商品观察角度")
        idea = re.sub(r"[\W_\d]+", "", str(design.get("visible_idea") or "").lower())
        if len(idea) < 8:
            raise ValueError(f"镜头{index}的visible_idea缺少具体可见关系")
        if idea in ideas:
            raise ValueError(f"镜头{index}重复同一画面命题，仅换编号不算新画面")
        ideas.add(idea)
        body, frame = design.get("body_state"), design.get("frame_pattern")
        if body not in BODY_STATES or frame not in FRAME_PATTERNS:
            raise ValueError(f"镜头{index}的body_state或frame_pattern无效")
        camera = shot.get("camera") or {}
        try:
            distance = float(camera["distance_m"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"镜头{index}缺少实际拍摄距离distance_m") from exc
        if not 0 < distance <= 1000:
            raise ValueError(f"镜头{index}拍摄距离无效")
        proximity = "near" if distance < 1.5 else "human" if distance < 5 else "far"
        groups[(body, frame, proximity)] += 1
    constrained = (options.get("lookbook_story") or {}).get("camera_constraints") or {}
    requested_repetition = re.search(r"(?:同一|相同|统一|固定).{0,8}(?:姿势|站姿|构图|景别)|(?:same|identical|fixed)\s+(?:pose|composition|framing)",
                                     str(options.get("instruction") or ""), re.I)
    if len(shots) >= 6 and options.get("lookbook_bold_editorial", True) and constrained.get("mode") != "restrained" and not requested_repetition:
        if max(groups.values(), default=0) > len(shots) / 2:
            raise ValueError("系列构图重复：过半镜头共享身体状态、画框结构及观察距离；请重做这些画面的可见关系，不能只改正侧背、焦距或风险评分")
