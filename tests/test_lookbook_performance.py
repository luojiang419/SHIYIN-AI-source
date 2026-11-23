import copy
import json
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.lookbook_brief import editorial_generation_prompt
from canvas_core.lookbook_planner import compact_planning_request, expand_compact_plan
from canvas_core.lookbook_performance import PERFORMANCE_PLANNING_RULES, PERFORMANCE_EXECUTION_RULES, PERFORMANCE_QA
from canvas_core.qwen_image_prompt import lookbook_prompt
from tests.test_lookbook_compact_planner import source, compact_plan


def performed_plan():
    snapshot, plan = source(), compact_plan()
    plan["campaign_bible"]["performance_direction"] = "从风吹入巷口的爽快，到看见自己反射的玩味，保留认真观察的停顿"
    panels = plan["shot_cards"][0]["panel_cards"]
    panels[0]["micro_expression"] = "风扑向脸时眯眼，嘴角拉开笑出一口气，面颊抬起"
    panels[1]["micro_expression"] = "看见反射后眉尾抬起，抿住笑意仍鼓起单侧面颊"
    panels[2]["micro_expression"] = "脸被画框裁掉，本格面部不可见"
    expanded = expand_compact_plan(plan, snapshot)
    return snapshot, expanded


def test_compact_planner_receives_performance_audit_once_and_no_smile_template():
    snapshot = source()
    system, message = compact_planning_request(snapshot, snapshot["options"]["lookbook_layout_intent"])
    assert system.count(PERFORMANCE_PLANNING_RULES) == 1
    assert "先有反应再选择神态" in system
    assert "不要固定笑/怒/惊讶配额" in system
    schema = json.loads(message.split("JSON结构：")[-1])
    assert "performance_direction" in schema["campaign_bible"]
    assert "眼眉/嘴颊变化" in schema["shot_cards"][0]["panel_cards"][0]["micro_expression"]
    assert len(system + message) < 8500


def test_face_muscle_reactions_and_shared_performance_survive_image_compilation():
    snapshot, plan = performed_plan()
    before = copy.deepcopy(plan)
    card = plan["shot_cards"][0]
    prompt = editorial_generation_prompt("自然购物情境", plan["campaign_bible"], card, [], snapshot["options"]["lookbook_layout_intent"])
    assert prompt.count(PERFORMANCE_EXECUTION_RULES) == 1
    assert "stable facial anatomy" in prompt and "facial muscles and expression change" in prompt
    assert "exact facial relationships" not in prompt
    assert plan["campaign_bible"]["performance_direction"] in prompt
    for panel in card["panel_cards"][:3]:
        assert panel["micro_expression"] in prompt
    assert plan == before


@pytest.mark.parametrize("single", [False, True])
def test_qwen_preserves_performance_and_does_not_add_faces_to_detail(single):
    snapshot, plan = performed_plan()
    snapshot["options"]["lookbook_bible"] = plan["campaign_bible"]
    card = plan["shot_cards"][0]
    if single:
        card = {**card, "panel_cards": [card["panel_cards"][2]]}
    prompt = lookbook_prompt(snapshot, card, [], single_panel=single)
    assert prompt.count(PERFORMANCE_EXECUTION_RULES) == 1
    assert plan["campaign_bible"]["performance_direction"] in prompt
    assert (card["panel_cards"][0]["micro_expression"]) in prompt


@pytest.mark.asyncio
@pytest.mark.parametrize("instruction", ["自然购物情境", "整组统一冷淡无表情，不微笑"])
@pytest.mark.parametrize("legacy", [False, True])
async def test_real_review_separately_checks_faces_and_respects_user_neutrality(instruction, legacy):
    snapshot = source()
    snapshot["options"]["instruction"] = instruction
    if legacy:
        snapshot["options"].pop("lookbook_story")
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(return_value={"text": '{"passed":false,"score":60,"weak_indices":[0]}'})) as llm:
        review = await main.analyze_lookbook_outputs(snapshot, ["/assets/output/test.png"])
    request = llm.call_args.args[0]
    assert request.system_prompt.count(PERFORMANCE_QA) == 1
    assert instruction in request.system_prompt
    assert "视线方向、头部角度或换姿势" in request.system_prompt
    assert "明确要统一无表情" in request.system_prompt
    assert not review["passed"]
