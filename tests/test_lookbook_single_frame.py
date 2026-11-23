"""单图、独立系列和宫格在正式两阶段入口使用同一交付容量。"""
import copy
import json
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.fashion_director import normalize_plan
from canvas_core.lookbook_brief import delivery_story_rules
from canvas_core.lookbook_planner import compact_planning_request, expand_compact_plan
from canvas_core.lookbook_story import resolve_lookbook_layout_intent, resolve_lookbook_settings
from tests.test_lookbook_compact_planner import compact_plan, source
from tests.test_lookbook_two_stage import story_response


def single_source(count=1):
    snapshot = source()
    snapshot["count"] = count
    snapshot["options"].update(
        instruction="同一场景中的时尚肖像，保持所选胶片风格",
        lookbook_manual_overrides={"count": count},
        lookbook_layout_selection={"preset_id": "single-frame"},
        lookbook_layout_intent=resolve_lookbook_layout_intent("", {"preset_id": "single-frame"}, "3:4"),
    )
    return snapshot


def flat_plan(count=1):
    data = compact_plan()
    data["shot_cards"] = data["shot_cards"][0]["panel_cards"][:count]
    return data


@pytest.mark.parametrize("count", [1, 2, 3])
@pytest.mark.asyncio
async def test_flat_single_photographs_pass_actual_fashion_entry_once(count):
    snapshot, data = single_source(count), flat_plan(count)
    original = copy.deepcopy(data)
    llm = AsyncMock(return_value={"text": json.dumps(data)})
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", llm):
        result, meta = await main.enrich_fashion_director_storyboard(snapshot)
    assert meta["status"] == "succeeded", meta
    assert llm.await_count == 1
    assert meta["panel_count"] == count
    assert data == original
    for index, card in enumerate(result["options"]["lookbook_shot_cards"], 1):
        assert card["index"] == index
        assert len(card["panel_cards"]) == 1
        assert card["panel_cards"][0]["index"] == 1
        assert card["panel_cards"][0]["action_chain"] == original["shot_cards"][index-1]["action_chain"]
    prompts = main.lookbook_generation_prompts(result)
    assert len(prompts) == count
    for index, prompt in enumerate(prompts):
        assert "SINGLE-FRAME HARD STOP" in prompt
        assert original["shot_cards"][index]["composition"] in prompt
        assert "GRID MAP" not in prompt
        assert "PANEL 2" not in prompt


@pytest.mark.parametrize("count", [1, 2])
def test_nested_single_frame_remains_supported(count):
    snapshot, data = single_source(count), flat_plan(count)
    data["shot_cards"] = [{"index": i, "panel_cards": [{**panel, "index": 1}]} for i, panel in enumerate(data["shot_cards"], 1)]
    _, cards = normalize_plan(expand_compact_plan(data, snapshot), count, snapshot["options"]["lookbook_layout_intent"], compiled=True)
    assert len(cards) == count
    assert all(len(card["panel_cards"]) == 1 for card in cards)


def test_single_adapter_never_silently_discards_extra_panels_or_invents_a_missing_shot():
    snapshot = single_source()
    with pytest.raises(ValueError, match="1 个独立镜头"):
        normalize_plan(expand_compact_plan(compact_plan(), snapshot), 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)
    data = flat_plan()
    data["shot_cards"][0].pop("action_chain")
    with pytest.raises(ValueError, match="action_chain"):
        normalize_plan(expand_compact_plan(data, snapshot), 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)


def test_grid_still_rejects_a_single_flat_shot():
    snapshot = source()
    with pytest.raises(ValueError, match="9 个独立镜头"):
        normalize_plan(expand_compact_plan(flat_plan(), snapshot), 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)


@pytest.mark.parametrize("count,preset,panels", [(1, "single-frame", 1), (2, "single-frame", 1), (1, "grid-2x2", 4), (1, "grid-3x3", 9), (2, "grid-3x3", 9)])
@pytest.mark.asyncio
async def test_story_and_shot_requests_share_delivery_capacity_and_selected_style(count, preset, panels):
    snapshot = single_source(count)
    snapshot["options"].pop("lookbook_story")
    snapshot["options"]["lookbook_style"] = {"id": "fw-film", "prompt": "保留青色暗部和真实胶片颗粒"}
    snapshot["options"]["lookbook_layout_selection"] = {"preset_id": preset}
    snapshot["options"]["lookbook_layout_intent"] = resolve_lookbook_layout_intent("", {"preset_id": preset}, "3:4")
    llm = AsyncMock(return_value={"text": json.dumps(story_response(count=count))})
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", llm):
        result, meta = await main.enrich_lookbook_story_brief(snapshot)
    assert meta["status"] == "succeeded", meta
    request = llm.call_args.args[0]
    capacity = f"{count}张成品，每张{panels}个画面，共{count*panels}个可见瞬间"
    assert capacity in request.system_prompt
    assert "保留青色暗部和真实胶片颗粒" in request.message
    assert "多宫格不等于多个场景" in request.system_prompt
    assert "同一场景中的时尚肖像" in request.message
    system, message = compact_planning_request(result, result["options"]["lookbook_layout_intent"])
    assert capacity in system
    assert "保留青色暗部和真实胶片颗粒" in message
    if count * panels == 1:
        assert "beats恰好1项" in request.system_prompt
        assert "不写先后流程" in system
    else:
        assert "单图情境约束" not in request.system_prompt


@pytest.mark.asyncio
async def test_explicit_text_count_overrides_old_node_before_story_is_written():
    snapshot = single_source(3)
    snapshot["options"].pop("lookbook_story")
    snapshot["options"]["instruction"] = "只生成1张单图，表现一个场景"
    llm = AsyncMock(return_value={"text": json.dumps(story_response(count=1))})
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", llm):
        result, meta = await main.enrich_lookbook_story_brief(snapshot)
    assert meta["status"] == "succeeded", meta
    assert result["count"] == 1
    assert "1张成品，每张1个画面，共1个可见瞬间" in llm.call_args.args[0].system_prompt


def test_delivery_rule_distinguishes_one_grid_from_one_photograph():
    assert "beats恰好1项" in delivery_story_rules(1, {"explicit": False})
    grid = delivery_story_rules(1, {"explicit": True, "panel_count": 4})
    assert "共4个可见瞬间" in grid
    assert "beats恰好1项" not in grid


@pytest.mark.parametrize("text,selection,count", [
    ("生成1张四宫格，四个画面都在同一场景", None, 1),
    ("生成2张九宫格，每张9个镜头", None, 2),
    ("四个画面在同一场景", {"preset_id": "grid-2x2"}, 1),
    ("四宫格，四个画面在同一场景", None, 1),
    ("生成4个镜头的独立照片", {"preset_id": "single-frame"}, 4),
    ("生成2张，改成3张，每张四个画面", {"preset_id": "grid-2x2"}, 3),
    ("生成2张，服装参考这9张图", None, 2),
    ("生成3张，使用9张参考图", None, 3),
    ("根据这9张图创作服装大片", None, 1),
])
def test_delivered_image_count_is_separate_from_internal_panel_count(text, selection, count):
    settings = resolve_lookbook_settings(text, node_settings={"count": 1}, manual_overrides={"count": 1}, layout_selection=selection)
    assert settings["values"]["count"] == count


@pytest.mark.asyncio
async def test_one_four_panel_image_stays_one_output_in_both_stages():
    snapshot = single_source()
    snapshot["options"].pop("lookbook_story")
    snapshot["options"].update(instruction="生成1张四宫格，四个画面都在同一场景", lookbook_layout_selection={"preset_id": "auto"})
    snapshot["options"]["lookbook_manual_overrides"] = {}
    data = compact_plan()
    data["shot_cards"][0]["panel_cards"] = data["shot_cards"][0]["panel_cards"][:4]
    llm = AsyncMock(side_effect=[{"text": json.dumps(story_response(count=9))}, {"text": json.dumps(data)}])
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", llm):
        result, story = await main.enrich_lookbook_story_brief(snapshot)
        result, plan = await main.enrich_fashion_director_storyboard(result)
    assert story["status"] == plan["status"] == "succeeded"
    assert result["count"] == 1
    assert result["options"]["lookbook_layout_selection"] == {"preset_id": "auto"}
    assert len(result["options"]["lookbook_shot_cards"]) == 1
    assert len(result["options"]["lookbook_shot_cards"][0]["panel_cards"]) == 4
    assert "1张成品，每张4个画面，共4个可见瞬间" in llm.call_args_list[0].args[0].system_prompt
    assert len(main.lookbook_generation_prompts(result)) == 1
