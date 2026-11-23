import copy
import json
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.fashion_director import full_skill, normalize_plan
from canvas_core.lookbook_brief import normalize_story, validate_story_shots, photographic_shot
from canvas_core.lookbook_planner import PLANNER_VERSION, CAMERA_FIELDS, DESIGN_FIELDS, compact_planning_request, expand_compact_plan, apply_plan_patch, remove_duplicate_json_closer
from canvas_core.lookbook_story import resolve_lookbook_layout_intent
from tests.test_lookbook_two_stage import fixture, story_response, shots_response


def compact_plan():
    shots = shots_response(9)["shot_cards"]
    for index, shot in enumerate(shots):
        for key in ("beat", "story_purpose", "continuity_in", "continuity_out", "wardrobe_focus"):
            shot.pop(key)
        camera = shot["camera"]
        camera["projection"] = "rectilinear"
        for key in ("angle", "perspective_effect"):
            camera.pop(key)
        letter = "甲乙丙丁戊己庚辛壬"[index]
        shot.update(action_chain=f"转向{letter}处阴影展开衣袖", micro_expression="看向袖口微笑",
                    weight_and_contact="双脚承重，指尖压出衣褶", composition=f"衣料与{letter}处墙缝交错")
    return {"plan_version": PLANNER_VERSION, "campaign_bible": {
        "identity": "同一人的脸发特征", "wardrobe": "参考原造型和配饰", "environment": "原石廊空间",
        "physical_light": "东侧漫射天光", "photographic_surface": "自然柔和数字影调",
        "axis_map": "人物从左向右行走", "camera_intensity": 4,
    }, "shot_cards": [{"index": 1, "panel_cards": shots}]}


def source():
    return fixture(count=1, lookbook_bold_editorial=True,
                   lookbook_story=normalize_story(story_response(), 1),
                   lookbook_layout_intent=resolve_lookbook_layout_intent("", {"preset_id": "grid-3x3"}, "16:9"),
                   lookbook_style={"id": "fashion-advertising", "source": "builtin", "prompt": "完整内置风格说明" * 1000})


def test_runtime_contract_is_small_without_full_skill_or_repeated_builtin_prompt():
    snapshot = source()
    system, message = compact_planning_request(snapshot, snapshot["options"]["lookbook_layout_intent"])
    assert len(system) + len(message) < 8000
    assert full_skill() not in system + message
    assert "完整内置风格说明" not in system + message
    schema = json.loads(message.split("JSON结构：")[-1])
    panel = schema["shot_cards"][0]["panel_cards"][0]
    assert not {"story_purpose", "continuity_in", "continuity_out", "render_prompt", "composition_risk"}.intersection(panel)
    assert len(panel["camera"]) == len(CAMERA_FIELDS)
    assert len(panel["image_design"]) == len(DESIGN_FIELDS)
    assert json.dumps(CAMERA_FIELDS) in message and json.dumps(DESIGN_FIELDS) in message
    assert snapshot["options"]["lookbook_story"]["creative_concept"]["visual_hook"] in system
    assert "至少5格空间突破，其中至少3格真实强俯仰" in message


@pytest.mark.parametrize("style", [{"id": "fashion-advertising", "source": "custom"}, {"id": "fashion-advertising"}, {"id": "fw-film", "source": "builtin"}])
def test_user_brief_and_custom_or_other_style_are_not_truncated(style):
    snapshot = source()
    snapshot["options"].update(instruction="用户指定重要细节" * 1200, lookbook_style={**style, "prompt": "独有的摄影风格要求"})
    system, message = compact_planning_request(snapshot, snapshot["options"]["lookbook_layout_intent"])
    assert snapshot["options"]["instruction"] in message
    assert "独有的摄影风格要求" in message


def test_compact_data_expands_without_changing_camera_action_or_expression():
    snapshot, data = source(), compact_plan()
    original = copy.deepcopy(data)
    expanded = expand_compact_plan(data, snapshot)
    assert data == original
    bible, cards = normalize_plan(expanded, 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)
    cards = validate_story_shots(cards, snapshot["options"])
    shot = cards[0]["panel_cards"][0]
    for key in ("action_chain", "micro_expression", "weight_and_contact", "composition"):
        assert shot[key] == data["shot_cards"][0]["panel_cards"][0][key]
    assert shot["camera"]["pitch_deg"] == 30
    assert shot["camera"]["perspective_effect"] == shot["camera"]["visible_geometry"]
    assert "lighting" not in json.loads(photographic_shot(shot))  # 公共光线由共享世界编译一次。


def test_packed_panels_reduce_serialized_output_without_losing_visual_decisions():
    snapshot, original = source(), compact_plan()
    for panel in original["shot_cards"][0]["panel_cards"]:
        panel["camera"]["projection"] = "rectilinear"
    packed = copy.deepcopy(original)
    for panel in packed["shot_cards"][0]["panel_cards"]:
        for key, fields in (("camera", CAMERA_FIELDS), ("image_design", DESIGN_FIELDS)):
            panel[key] = [panel[key][field] for field in fields]
    assert len(json.dumps(packed)) < len(json.dumps(original)) * .9
    expanded = expand_compact_plan(packed, snapshot)
    for expected, actual in zip(original["shot_cards"][0]["panel_cards"], expanded["shot_cards"][0]["panel_cards"]):
        assert actual["image_design"] == expected["image_design"]
        assert all(actual["camera"][key] == value for key, value in expected["camera"].items())
        assert actual["micro_expression"] == expected["micro_expression"]
    bible, cards = normalize_plan(expanded, 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)
    validate_story_shots(cards, snapshot["options"])


@pytest.mark.parametrize("key,length", [("camera", 8), ("camera", 10), ("image_design", 2), ("image_design", 4)])
def test_packed_panels_reject_missing_or_shifted_positions(key, length):
    data = compact_plan()
    data["shot_cards"][0]["panel_cards"][0][key] = ["value"] * length
    with pytest.raises(ValueError, match="数组必须恰好"):
        expand_compact_plan(data, source())


def test_missing_shared_camera_intensity_inherits_first_stage_semantic_decision():
    snapshot, data = source(), compact_plan()
    snapshot["options"]["lookbook_story"]["camera_direction"] = {
        "goal": "安静的空间延展", "visual_strategy": "宽阔空间中的克制观看", "expression_level": 2,
        "optics_intent": "wide", "spatial_freedom": "open", "source": "adaptive", "user_quote": "", "constraints": []}
    data["campaign_bible"].pop("camera_intensity")
    expanded = expand_compact_plan(data, snapshot)
    assert expanded["campaign_bible"]["camera_intensity"] == 2
    bible, cards = normalize_plan(expanded, 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)
    validate_story_shots(cards, snapshot["options"])


def test_labeled_position_values_from_real_model_do_not_trigger_another_request():
    snapshot, data = source(), compact_plan()
    for panel in data["shot_cards"][0]["panel_cards"]:
        panel["camera"]["projection"] = "rectilinear"
        for key, fields in (("camera", CAMERA_FIELDS), ("image_design", DESIGN_FIELDS)):
            panel[key] = [f"{field}:{panel[key][field]}" for field in fields]
    bible, cards = normalize_plan(expand_compact_plan(data, snapshot), 1,
        snapshot["options"]["lookbook_layout_intent"], compiled=True)
    validate_story_shots(cards, snapshot["options"])
    assert cards[0]["panel_cards"][0]["camera"]["pitch_deg"] == 30


def test_auto_style_selection_is_preserved_without_sending_the_whole_style_library():
    snapshot = source()
    snapshot["options"].update(lookbook_style={"id": "auto"}, lookbook_auto_decision={
        "selected_style_id": "fw-film", "selected_style_name": "本轮选定胶片", "art_direction": "保留青色暗部和真实颗粒"})
    _, message = compact_planning_request(snapshot, snapshot["options"]["lookbook_layout_intent"])
    assert "fw-film" in message and "保留青色暗部和真实颗粒" in message


def test_long_explicit_input_keeps_all_text_without_exceeding_message_limit():
    snapshot = source()
    snapshot["options"]["instruction"] = "用户明确的长篇逐镜要求" * 2000
    system, message = compact_planning_request(snapshot, snapshot["options"]["lookbook_layout_intent"])
    main.CanvasLLMRequest(system_prompt=system, message=message)
    assert snapshot["options"]["instruction"] in system + message
    assert len(message) < 20000


def test_missing_visual_decisions_are_not_filled_with_generic_placeholders():
    snapshot, data = source(), compact_plan()
    data["shot_cards"][0]["panel_cards"][2].pop("action_chain")
    with pytest.raises(ValueError, match="action_chain"):
        normalize_plan(expand_compact_plan(data, snapshot), 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)


def test_missing_protocol_label_does_not_force_a_full_rewrite_of_valid_compact_fields():
    snapshot, data = source(), compact_plan()
    data.pop("plan_version")
    expanded = expand_compact_plan(data, snapshot, expected_compact=True)
    _, cards = normalize_plan(expanded, 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)
    validate_story_shots(cards, snapshot["options"])


def test_one_extra_closing_brace_does_not_trigger_another_model_request():
    original = compact_plan()
    text = json.dumps(original, ensure_ascii=False, separators=(",", ":"))
    broken = text[:-5] + "}" + text[-5:]
    diagnostics = {}
    assert main._parse_lookbook_json(broken, diagnostics=diagnostics) == original
    assert diagnostics["local_format_repair"] == "removed-one-duplicate-trailing-closer"


@pytest.mark.parametrize("value", ['{"x":"unfinished}}', '{"cards":[{"index":1}', '{"x":[1,2', '{"x":]}', '{"x":"quoted } brace"}'])
def test_format_normalization_does_not_invent_missing_content_or_change_valid_strings(value):
    assert remove_duplicate_json_closer(value) == value


def test_product_target_comes_from_user_story_and_dominance_is_still_checked():
    snapshot, data = source(), compact_plan()
    snapshot["options"]["lookbook_story"]["wardrobe"].update(focus_mode="product", target="指定牛仔裤")
    data["campaign_bible"]["product_direction"] = {"target": "错误上衣", "coverage": ["错误"]}
    expanded = expand_compact_plan(data, snapshot)
    assert expanded["campaign_bible"]["product_direction"]["target"] == "指定牛仔裤"
    _, cards = normalize_plan(expanded, 1, snapshot["options"]["lookbook_layout_intent"], compiled=True)
    with pytest.raises(ValueError, match="product_emphasis"):
        validate_story_shots(cards, snapshot["options"])


@pytest.mark.asyncio
async def test_actual_fashion_entry_uses_small_request_and_records_rejected_then_accepted_call():
    snapshot = source()
    flat = compact_plan()
    for panel in flat["shot_cards"][0]["panel_cards"]:
        panel["camera"]["pitch_deg"] = 0
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(side_effect=[{"text": json.dumps(flat)}, {"text": json.dumps(compact_plan()), "timing": {"first_text_after_seconds": 1.2}}])) as llm:
        result, meta = await main.enrich_fashion_director_storyboard(snapshot)
    assert meta["status"] == "succeeded"
    assert [c["status"] for c in meta["planner_calls"]] == ["rejected", "accepted"]
    assert meta["planner_calls"][0]["input_chars"] < 8000
    assert meta["planner_calls"][1]["timing"]["first_text_after_seconds"] == 1.2
    assert full_skill() not in llm.call_args.args[0].system_prompt
    prompt, = main.lookbook_generation_prompts(result)
    assert "LOOK UP" in prompt and "LOOK DOWN" in prompt


@pytest.mark.asyncio
async def test_unchanged_valid_compact_plan_is_reused_without_another_llm_call():
    snapshot = source()
    bible, cards = normalize_plan(expand_compact_plan(compact_plan(), snapshot), 1,
                                  snapshot["options"]["lookbook_layout_intent"], compiled=True)
    snapshot["options"].update(lookbook_bible=bible, lookbook_shot_cards=cards)
    with patch.object(main, "canvas_llm", new=AsyncMock()) as llm:
        _, meta = await main.enrich_fashion_director_storyboard(snapshot)
    assert meta["status"] == "provided"
    llm.assert_not_awaited()


@pytest.mark.asyncio
async def test_network_failure_records_elapsed_without_retrying_whole_planning():
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(side_effect=RuntimeError("network failed"))) as llm:
        _, meta = await main.enrich_fashion_director_storyboard(source())
    assert meta["status"] == "failed" and llm.await_count == 1
    assert meta["planner_calls"][0]["status"] == "failed"
    assert "elapsed_seconds" in meta["planner_calls"][0]


@pytest.mark.asyncio
async def test_only_the_invalid_panel_is_replaced_without_rewriting_the_other_eight():
    snapshot, original = source(), compact_plan()
    flat = copy.deepcopy(original)
    flat["shot_cards"][0]["panel_cards"][0]["camera"]["pitch_deg"] = 0
    flat["shot_cards"][0]["panel_cards"][1]["camera"]["pitch_deg"] = 0
    patch_data = {"panel_patches": [{"output_index": 1, "panel_index": 1, "panel": original["shot_cards"][0]["panel_cards"][0]}]}
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(side_effect=[{"text": json.dumps(flat)}, {"text": json.dumps(patch_data)}])) as llm:
        result, meta = await main.enrich_fashion_director_storyboard(snapshot)
    assert meta["status"] == "succeeded"
    assert [call["mode"] for call in meta["planner_calls"]] == ["complete", "patch"]
    assert "不重写整份方案" in llm.call_args.args[0].message
    panels = result["options"]["lookbook_shot_cards"][0]["panel_cards"]
    for actual, expected in zip(panels[1:], flat["shot_cards"][0]["panel_cards"][1:]):
        assert actual["image_design"] == expected["image_design"]
        assert actual["camera"]["pitch_deg"] == expected["camera"]["pitch_deg"]
        assert actual["action_chain"] == expected["action_chain"]


@pytest.mark.parametrize("change", [
    {"output_index": 2, "panel_index": 1, "panel": {}},
    {"output_index": 1, "panel_index": 20, "panel": {"index": 20}},
    {"output_index": True, "panel_index": 1, "panel": {"index": 1}},
    {"output_index": 1, "panel_index": 2, "panel": {"index": 1}},
])
def test_patch_cannot_change_arbitrary_outputs_or_skip_panel_numbers(change):
    with pytest.raises(ValueError):
        apply_plan_patch(compact_plan(), {"panel_patches": [change]})


@pytest.mark.asyncio
@pytest.mark.parametrize("streamed", [True, False])
async def test_llm_timing_records_first_text_and_preserves_progress_callback(streamed):
    progress = []

    async def transport(_transport, _messages, _retry, on_text_delta=None):
        if streamed:
            await on_text_delta("首段")
            await on_text_delta("后段")
        return {"output_text": "完整结果", "usage": {"output_tokens": 8}}

    with patch.object(main, "resolve_chat_transport", return_value={"provider": {"id": "test"}, "model": "test", "protocol": "responses"}), patch.object(main, "request_llm_json", new=transport):
        result = await main.canvas_llm(main.CanvasLLMRequest(message="测试"), progress_callback=progress.append)
    assert result["text"] == "完整结果"
    assert result["timing"]["streamed_text_observed"] is streamed
    assert (result["timing"]["first_text_after_seconds"] is not None) is streamed
    assert progress == (["首段", "后段"] if streamed else [])
