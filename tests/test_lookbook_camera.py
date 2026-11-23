import json
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.lookbook_brief import (
    bold_direction_active, editorial_generation_prompt, photographic_shot,
    validate_story_shots, story_handoff, editorial_planning_message,
)
from canvas_core.lookbook_camera import CAMERA_DESIGN_RULES, CAMERA_QA, validate_camera_designs
from tests.test_lookbook_two_stage import fixture, shots_response, story_response
from tests.test_lookbook_editorial import grid_plan, options


def level_series(count=9):
    shots = shots_response(count)["shot_cards"]
    for shot in shots:
        shot["camera"].update(pitch_deg=0, roll_deg=20, height_m=1.4)
        shot["composition_risk"] = 5
    return shots


def test_different_poses_crops_and_dutch_roll_cannot_hide_safe_camera_overload():
    # 现有设计检查能通过的“坐/蹲/站+不同画框”仍然全部平拍。
    shots = level_series()
    for index, shot in enumerate(shots):
        shot["image_design"]["body_state"] = ["standing", "seated", "crouched"][index % 3]
        shot["image_design"]["frame_pattern"] = ["offset", "graphic", "occluded"][index % 3]
    with pytest.raises(ValueError, match="SAFE_CAMERA_OVERLOAD"):
        validate_camera_designs(shots, enabled=True)


def test_one_overhead_in_nine_is_still_flat_overload():
    shots = level_series()
    shots[6]["camera"].update(pitch_deg=-40, height_m=2.8)
    with pytest.raises(ValueError, match="至少需5格"):
        validate_camera_designs(shots, enabled=True)
    shots[0]["camera"].update(pitch_deg=35, height_m=.35)
    shots[4]["camera"].update(lens_mm=24, distance_m=.7)
    shots[2]["camera"].update(pitch_deg=-30, height_m=2.6)
    shots[7]["camera"].update(lens_mm=28, distance_m=1)
    validate_camera_designs(shots, enabled=True)


def test_copying_one_low_angle_is_not_a_sequence():
    shots = level_series()
    for shot in shots:
        shot["camera"]["pitch_deg"] = 30
    with pytest.raises(ValueError, match="相同"):
        validate_camera_designs(shots, enabled=True)


def test_planning_keeps_margin_for_a_viewpoint_flattened_by_image_model():
    shots = level_series()
    shots[0]["camera"].update(pitch_deg=29, height_m=.42, lens_mm=24, distance_m=.95)
    shots[3]["camera"].update(pitch_deg=-54, height_m=2.45, lens_mm=28, distance_m=1.1)
    shots[6]["camera"].update(pitch_deg=18, height_m=.98, lens_mm=24, distance_m=.72)
    with pytest.raises(ValueError, match="保留生图余量"):
        validate_camera_designs(shots, enabled=True)


def test_near_wide_labels_without_real_pitch_do_not_replace_camera_architecture():
    shots = level_series()
    for shot in shots[:5]:
        shot["camera"].update(lens_mm=24, distance_m=.7)
    with pytest.raises(ValueError, match="强俯仰"):
        validate_camera_designs(shots, enabled=True)
    assert "CLOSE WIDE PERSPECTIVE" in photographic_shot(shots[0])


@pytest.mark.parametrize("key,value", [("pitch_deg", float("nan")), ("height_m", float("inf")),
                                      ("pitch_deg", 100), ("roll_deg", True), ("lens_mm", 0)])
def test_invalid_geometry_is_rejected(key, value):
    shots = shots_response()["shot_cards"]
    shots[0]["camera"][key] = value
    with pytest.raises(ValueError):
        validate_camera_designs(shots, enabled=True)


def test_explicit_camera_limits_and_disabled_bold_mode_respected():
    for instruction in ("只用85mm镜头", "不用广角", "统一构图，摄影机位保持克制"):
        value = {"lookbook_bold_editorial": True, "instruction": instruction,
                 "lookbook_story": {"camera_constraints": {"mode": "restrained", "quote": instruction}}}
        assert not bold_direction_active(value)
        validate_camera_designs(level_series(), enabled=bold_direction_active(value))
    validate_camera_designs(level_series(), enabled=False)


def test_unquoted_model_restraint_cannot_bypass_camera_guard():
    value = {"lookbook_bold_editorial": True, "instruction": "南法购物",
             "lookbook_story": {"camera_constraints": {"mode": "restrained", "quote": "摄影保持克制"}}}
    assert bold_direction_active(value)
    with pytest.raises(ValueError, match="SAFE_CAMERA_OVERLOAD"):
        validate_camera_designs(level_series(), enabled=bold_direction_active(value))


def test_fixed_camera_request_does_not_depend_on_model_constraint_label():
    assert not bold_direction_active({"lookbook_bold_editorial": True, "instruction": "固定机位，统一平视"})


def test_angle_height_framing_and_zero_pitch_survive_compiler():
    shot = level_series()[0]
    shot["camera"].update(angle="站在人物上方陡俯", height="从台阶高处观察", framing="头肩切入左上方")
    compiled = json.loads(photographic_shot(shot))
    for key in ("angle", "height", "framing", "pitch_deg", "roll_deg"):
        assert compiled["camera"][key] == shot["camera"][key]
    assert "NEAR-LEVEL VIEW" in compiled["camera_execution"]
    assert list(compiled)[0] == "camera_execution"
    shot["camera"]["pitch_deg"] = -60
    assert "LOOK DOWN" in photographic_shot(shot)
    from canvas_core.qwen_image_prompt import lookbook_prompt
    prompt = lookbook_prompt({"options": {}}, shot, [])
    assert "光轴俯仰-60度" in prompt
    assert shot["camera"]["angle"] in prompt


def test_each_grid_must_pass_instead_of_borrowing_other_outputs_angles():
    cards = [grid_plan()["shot_cards"][0], grid_plan()["shot_cards"][0]]
    for panel in cards[1]["panel_cards"]:
        panel["camera"].update(pitch_deg=0)
        panel["image_design"]["visible_idea"] += "延伸的不同墙面"
        panel["composition"] += "沿台阶另一侧铺开的形体"
    value = {**options(), "lookbook_bold_editorial": True}
    with pytest.raises(ValueError, match="SAFE_CAMERA_OVERLOAD"):
        validate_story_shots(cards, value)


def test_camera_contract_is_not_duplicated_between_handoff_and_planner():
    from canvas_core.fashion_director import planning_message
    value = {**options(), "lookbook_bold_editorial": True}
    source = fixture(count=1, **value)
    for planner in (planning_message, editorial_planning_message):
        request = story_handoff(value) + planner(source, value["lookbook_layout_intent"])
        assert request.count(CAMERA_DESIGN_RULES) == 1
        assert CAMERA_QA not in request


@pytest.mark.asyncio
@pytest.mark.parametrize("bold", [True, False])
async def test_image_review_receives_camera_criteria_only_when_enabled(bold):
    source = fixture(count=1, **{**options(), "lookbook_bold_editorial": bold})
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(return_value={"text": json.dumps({"passed": True, "score": 90})})) as llm:
        await main.analyze_lookbook_outputs(source, ["/assets/output/grid.png"])
    assert (CAMERA_QA in llm.call_args.args[0].system_prompt) is bold


@pytest.mark.asyncio
async def test_real_planning_entry_repairs_flat_grid_before_image_generation():
    source = fixture(count=1, lookbook_bold_editorial=True, lookbook_layout_selection={"preset_id": "grid-2x2"})
    flat = grid_plan()
    for panel in flat["shot_cards"][0]["panel_cards"]:
        panel["camera"].update(pitch_deg=0)
    responses = [story_response(count=1), flat, grid_plan()]
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(side_effect=[{"text": json.dumps(v)} for v in responses])) as llm:
        result, meta = await main.prepare_lookbook_creation(source)
    assert not meta.get("failed_stage")
    assert llm.await_count == 3
    assert "SAFE_CAMERA_OVERLOAD" in str(llm.call_args_list[2])
    prompt, = main.lookbook_generation_prompts(result)
    assert "LOOK UP" in prompt and "LOOK DOWN" in prompt
    assert "CAMERA EXECUTION IS VISUAL" in prompt
