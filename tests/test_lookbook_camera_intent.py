import json
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.lookbook_camera_intent import camera_direction, camera_intent_rules, normalize_camera_direction
from canvas_core.lookbook_brief import bold_direction_active, effective_optics, generation_brief, normalize_story
from canvas_core.lookbook_planner import compact_planning_request
from canvas_core.qwen_image_prompt import lookbook_prompt
from tests.test_lookbook_compact_planner import source, compact_plan
from tests.test_lookbook_two_stage import fixture, story_response


def understood(quote, *, level=5, optics="free", freedom="open", constraints=None):
    return {"goal": "让衣物空间扑向观众而保留真实脸部", "expression_level": level,
            "visual_strategy": "利用外套廓形与街巷纵深形成前后尺度，脸退到衣料后方",
            "optics_intent": optics, "spatial_freedom": freedom, "source": "user", "user_quote": quote,
            "constraints": constraints or []}


@pytest.mark.parametrize("instruction,level,optics", [
    ("想让衣服像要冲出屏幕，脸还要自然", 5, "ultra_wide"),
    ("超广只是想多看环境，要安静，不要冲击感", 2, "ultra_wide"),
    ("视觉冲击力来自长焦压紧的街道，不靠广角", 5, "telephoto"),
])
def test_model_interpretation_controls_context_instead_of_keyword_switch(instruction, level, optics):
    options = {"instruction": instruction, "lookbook_bold_editorial": True,
               "lookbook_story": {"camera_direction": understood(instruction, level=level, optics=optics)}}
    assert camera_direction(options)["expression_level"] == level
    assert camera_direction(options)["optics_intent"] == optics
    assert effective_optics(options) == set()  # 模型选的技术手段不冒充用户指定镜头配额。
    assert bold_direction_active(options) is (level > 2)
    rules = camera_intent_rules(options)
    assert instruction in rules
    assert "固定焦段/格号/数量套餐" in rules
    assert "12–20mm" not in rules and "至少3格" not in rules


def test_unverified_model_quote_cannot_turn_proposal_into_user_restraint():
    options = {"instruction": "街头购物", "lookbook_bold_editorial": True,
               "lookbook_story": {"camera_direction": understood("只用固定机位", level=1, freedom="fixed",
                   constraints=[{"quote": "摄影保持克制", "effect": "固定机位"}])}}
    result = camera_direction(options)
    assert result["source"] == "adaptive" and result["spatial_freedom"] == "open"
    assert result["constraints"] == []
    assert bold_direction_active(options)


def test_semantic_spatial_limits_need_real_user_evidence():
    text = "画面要有压迫感；摄影师只能在门口那一点拍摄"
    direction = understood("画面要有压迫感", freedom="fixed",
                           constraints=[{"quote": "摄影师只能在门口那一点拍摄", "effect": "固定摄影位置"}])
    options = {"instruction": text, "lookbook_bold_editorial": True, "lookbook_story": {"camera_direction": direction}}
    assert not bold_direction_active(options)
    direction["constraints"][0]["quote"] = "用户没有说过的固定摄影要求"
    assert bold_direction_active(options)


@pytest.mark.parametrize("key,value", [("expression_level", True), ("expression_level", 6),
                                      ("optics_intent", "force14mm"), ("goal", ""), ("constraints", "固定")])
def test_semantic_handoff_structure_is_validated_without_selecting_photography(key, value):
    direction = understood("想要有力量")
    direction[key] = value
    with pytest.raises(ValueError, match="camera_direction"):
        normalize_camera_direction(direction)


def test_first_model_direction_is_preserved_once_for_compact_plan_and_execution():
    snapshot = source()
    instruction = "近处的衣服要像扑到眼前，脸别变形"
    story = story_response()
    story["camera_direction"] = understood(instruction, optics="ultra_wide")
    snapshot["options"].update(instruction=instruction, lookbook_story=normalize_story(story, 1))
    system, message = compact_planning_request(snapshot, snapshot["options"]["lookbook_layout_intent"])
    assert system.count('"visual_strategy"') == 1
    assert "扑向观众" in system
    schema = json.loads(message.split("JSON结构：")[-1])
    assert schema["campaign_bible"]["camera_intensity"] == 5
    camera = schema["shot_cards"][0]["panel_cards"][0]["camera"]
    assert all(camera[field] is None for field in ("lens_mm", "distance_m", "height_m", "pitch_deg", "roll_deg"))  # 不预设实际机位数字。
    assert "本次机位数量请准确核对" not in message
    assert "规划至少向上取整的一半格" not in system
    assert len(system + message) < 9500  # 仍为紧凑两阶段，不恢复整篇技能。
    assert "扑向观众" in generation_brief(snapshot["options"])
    assert snapshot["options"]["lookbook_story"]["creative_concept"]["visual_hook"] not in generation_brief(snapshot["options"])
    assert "扑向观众" in lookbook_prompt(snapshot, compact_plan()["shot_cards"][0], [])


@pytest.mark.asyncio
async def test_existing_first_call_understands_user_and_final_review_receives_same_goal():
    instruction = "她很沉静，但摄影不要保守，衣料要有扑面而来的空间感"
    snapshot = fixture(count=1, instruction=instruction)
    response = story_response(count=1)
    response["camera_direction"] = understood(instruction, optics="ultra_wide")
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(return_value={"text": json.dumps(response)})) as llm:
        result, meta = await main.enrich_lookbook_story_brief(snapshot)
    assert meta["status"] == "succeeded"
    assert llm.await_count == 1
    assert "否定、转折、程度" in llm.call_args.args[0].system_prompt
    assert result["options"]["lookbook_story"]["camera_direction"]["expression_level"] == 5
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(return_value={"text": '{"passed":true,"score":90}'})) as review:
        await main.analyze_lookbook_outputs(result, ["/assets/output/semantic-test.png"])
    assert "扑向观众" in review.call_args.args[0].system_prompt
    assert "实际图片评价" in review.call_args.args[0].system_prompt


def test_semantic_proposal_is_not_misrepresented_as_explicit_optical_request():
    instruction = "南法购物"
    direction = understood("", optics="ultra_wide")
    direction["source"] = "adaptive"
    settings = {"instruction": instruction, "lookbook_story": {"camera_direction": direction}}
    assert effective_optics(settings) == set()
    assert camera_direction(settings)["expression_level"] == 5  # 创意可大胆，不伪称用户指定焦段。


def test_raw_input_alone_does_not_trigger_new_fixed_camera_profile():
    assert camera_direction({"instruction": "超广、视觉冲击力"}) == {}
    assert camera_intent_rules({"instruction": "超广、视觉冲击力"}) == ""
    assert camera_intent_rules({}, stage="story") == camera_intent_rules({"instruction": "平静自然"}, stage="story")


def test_quoted_level_is_normalized_without_changing_model_decision():
    direction = understood("扑到眼前")
    direction["expression_level"] = "5"
    assert normalize_camera_direction(direction)["expression_level"] == 5


@pytest.mark.asyncio
async def test_complete_creation_keeps_two_model_calls_and_executes_semantic_strategy():
    snapshot = source()
    instruction = "想让衣服像要冲出屏幕，人物的脸要真实"
    snapshot["options"]["instruction"] = instruction
    snapshot["options"]["lookbook_layout_selection"] = {"preset_id": "grid-3x3"}
    response = story_response(count=1)
    response["camera_direction"] = understood(instruction, optics="ultra_wide")
    planned = compact_plan()
    for panel in planned["shot_cards"][0]["panel_cards"][:3]:
        panel["camera"].update(lens_mm=16, distance_m=.6)
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(side_effect=[{"text": json.dumps(response)}, {"text": json.dumps(planned)}])) as llm:
        result, meta = await main.prepare_lookbook_creation(snapshot)
    assert not meta.get("failed_stage"), meta
    assert llm.await_count == 2
    assert "扑向观众" in llm.call_args_list[1].args[0].system_prompt
    prompt, = main.lookbook_generation_prompts(result)
    assert "ULTRA-WIDE NEAR-FIELD PERSPECTIVE" in prompt
    assert "光学透视不等于改脸" in prompt


def test_semantic_plan_validates_geometry_without_fixed_angle_proportions():
    from canvas_core.lookbook_brief import validate_story_shots
    from canvas_core.lookbook_planner import expand_compact_plan
    snapshot = source()
    instruction = "超广只是想多看环境，要安静"
    snapshot["options"].update(instruction=instruction)
    snapshot["options"]["lookbook_story"]["camera_direction"] = understood(instruction, level=2, optics="wide")
    plan = compact_plan()
    for panel in plan["shot_cards"][0]["panel_cards"]:
        panel["camera"].update(pitch_deg=0, distance_m=5)
    expanded = expand_compact_plan(plan, snapshot)
    validate_story_shots(expanded["shot_cards"], snapshot["options"])
    expanded["shot_cards"][0]["panel_cards"][0]["camera"]["pitch_deg"] = float("nan")
    with pytest.raises(ValueError, match="有效范围"):
        validate_story_shots(expanded["shot_cards"], snapshot["options"])
