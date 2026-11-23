"""具名机位、旧数组兼容与一次定点纠正，不猜测摄影决定。"""
import copy
import json
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.lookbook_planner import (
    CAMERA_FIELDS, PLANNER_VERSION, CompactCameraFormatError, apply_plan_patch,
    compact_planning_request, expand_compact_plan, patch_message,
)
from tests.test_lookbook_compact_planner import compact_plan, source
from tests.test_lookbook_single_frame import single_source, flat_plan


def camera_of(data, position=1):
    return data["shot_cards"][0]["panel_cards"][position-1]["camera"]


def test_new_protocol_uses_named_camera_fields_and_keeps_compact_design():
    snapshot = source()
    system, message = compact_planning_request(snapshot, snapshot["options"]["lookbook_layout_intent"])
    schema = json.loads(message.split("JSON结构：")[-1])
    panel = schema["shot_cards"][0]["panel_cards"][0]
    assert schema["plan_version"] == PLANNER_VERSION == "lookbook-compact-plan-v3"
    assert isinstance(panel["camera"], dict)
    assert set(panel["camera"]) == set(CAMERA_FIELDS)
    assert isinstance(panel["image_design"], list)
    assert "禁止用位置数组" in system


@pytest.mark.parametrize("version", ["lookbook-compact-plan-v1", "lookbook-compact-plan-v2", PLANNER_VERSION, None])
def test_full_legacy_position_arrays_remain_lossless(version):
    snapshot, data = source(), compact_plan()
    if version:
        data["plan_version"] = version
    else:
        data.pop("plan_version")
    expected = copy.deepcopy(camera_of(data))
    camera = [expected[key] for key in CAMERA_FIELDS]
    data["shot_cards"][0]["panel_cards"][0]["camera"] = camera
    before = copy.deepcopy(data)
    expanded = expand_compact_plan(data, snapshot, expected_compact=True)
    assert data == before
    assert all(camera_of(expanded)[key] == expected[key] for key in CAMERA_FIELDS)


def test_fully_labeled_arrays_can_be_reordered_and_include_an_extra_named_decision():
    snapshot, data = source(), compact_plan()
    expected = copy.deepcopy(camera_of(data))
    labeled = [f"{field}：{expected[field]}" for field in reversed(CAMERA_FIELDS)]
    labeled.append("focus_strategy:前景袖口清晰，远处墙面自然虚化")
    data["shot_cards"][0]["panel_cards"][0]["camera"] = labeled
    actual = camera_of(expand_compact_plan(data, snapshot))
    assert all(actual[key] == expected[key] for key in CAMERA_FIELDS)
    assert actual["focus_strategy"] == "前景袖口清晰，远处墙面自然虚化"


@pytest.mark.parametrize("length", [0, 8, 10])
def test_unlabeled_arrays_with_wrong_length_are_never_truncated_or_defaulted(length):
    snapshot, data = source(), compact_plan()
    value = list(camera_of(data).values())[:length]
    if length == 10:
        value.append("额外透视描述，位置未知")
    data["shot_cards"][0]["panel_cards"][0]["camera"] = value
    with pytest.raises(CompactCameraFormatError) as error:
        expand_compact_plan(data, snapshot)
    assert error.value.issues[0]["output_index"] == 1
    assert error.value.issues[0]["panel_index"] == 1
    assert f"实际{length}项" in str(error.value)


def test_all_invalid_cameras_are_located_in_one_pass_across_outputs():
    snapshot, data = source(), compact_plan()
    data["shot_cards"].append({**copy.deepcopy(data["shot_cards"][0]), "index": 2})
    camera_of(data, 2).pop("projection")
    data["shot_cards"][1]["panel_cards"][6]["camera"] = [1, 2]
    before = copy.deepcopy(data)
    with pytest.raises(CompactCameraFormatError) as error:
        expand_compact_plan(data, snapshot)
    assert data == before
    assert [(i["output_index"], i["panel_index"]) for i in error.value.issues] == [(1, 2), (2, 7)]
    message = patch_message(error.value)
    assert '"output_index":2,"panel_index":7' in message
    assert "camera_patches" in message
    assert "projection" in message
    assert "不改动作、表情、构图" in message


@pytest.mark.parametrize("field", CAMERA_FIELDS)
def test_missing_named_fields_are_reported_without_inventing_defaults(field):
    data = compact_plan()
    camera_of(data).pop(field)
    with pytest.raises(CompactCameraFormatError, match=field):
        expand_compact_plan(data, source())


def test_duplicate_labels_and_partly_labeled_shifted_fields_are_not_silently_overwritten():
    data = compact_plan()
    expected = copy.deepcopy(camera_of(data))
    value = [f"{field}:{expected[field]}" for field in CAMERA_FIELDS]
    data["shot_cards"][0]["panel_cards"][0]["camera"] = [*value, value[0]]
    with pytest.raises(CompactCameraFormatError, match="重复"):
        expand_compact_plan(data, source())
    data["shot_cards"][0]["panel_cards"][0]["camera"] = [expected[key] for key in CAMERA_FIELDS]
    camera_of(data)[3] = "pitch_deg:25"
    with pytest.raises(CompactCameraFormatError, match="错位"):
        expand_compact_plan(data, source())


@pytest.mark.asyncio
@pytest.mark.parametrize("fashion", [True, False])
async def test_formal_entries_repair_only_all_invalid_cameras_in_one_retry(fashion):
    snapshot, original = source(), compact_plan()
    if not fashion:
        snapshot["options"]["lookbook_style"] = {"id": "fw-film", "source": "builtin"}
    broken = copy.deepcopy(original)
    for position in (2, 7):
        broken["shot_cards"][0]["panel_cards"][position-1]["camera"] = list(camera_of(original, position).values())[:-1]
    patch_data = {"camera_patches": [{"output_index": 1, "panel_index": position, "camera": camera_of(original, position)} for position in (2, 7)]}
    llm = AsyncMock(side_effect=[{"text": json.dumps(broken)}, {"text": json.dumps(patch_data)}])
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", llm):
        result, meta = await main.enrich_lookbook_storyboard(snapshot)
    assert meta["status"] == "succeeded", meta
    assert llm.await_count == 2
    assert [c["mode"] for c in meta["planner_calls"]] == ["complete", "patch"]
    assert "camera_patches" in llm.call_args.args[0].message
    assert '"panel_index":7' in llm.call_args.args[0].message
    for actual, expected in zip(result["options"]["lookbook_shot_cards"][0]["panel_cards"], original["shot_cards"][0]["panel_cards"]):
        for key in ("action_chain", "micro_expression", "composition", "image_design"):
            assert actual[key] == expected[key]
        assert all(actual["camera"][key] == expected["camera"][key] for key in CAMERA_FIELDS)


@pytest.mark.asyncio
async def test_second_standalone_image_is_patched_using_its_own_output_index():
    snapshot, original = single_source(2), flat_plan(2)
    broken = copy.deepcopy(original)
    broken["shot_cards"][1]["camera"].pop("roll_deg")
    patch_data = {"camera_patches": [{"output_index": 2, "panel_index": 1, "camera": original["shot_cards"][1]["camera"]}]}
    llm = AsyncMock(side_effect=[{"text": json.dumps(broken)}, {"text": json.dumps(patch_data)}])
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", llm):
        result, meta = await main.enrich_fashion_director_storyboard(snapshot)
    assert meta["status"] == "succeeded", meta
    assert len(main.lookbook_generation_prompts(result)) == 2
    assert result["options"]["lookbook_shot_cards"][1]["panel_cards"][0]["camera"]["roll_deg"] == 0


@pytest.mark.parametrize("change", [
    {"output_index": True, "panel_index": 1, "camera": {}},
    {"output_index": 2, "panel_index": 1, "camera": {}},
    {"output_index": 1, "panel_index": 10, "camera": {}},
    {"output_index": 1, "panel_index": 0, "camera": {}},
    {"output_index": 1, "panel_index": 1, "camera": [1, 2]},
])
def test_camera_patch_cannot_escape_or_extend_the_requested_panels(change):
    with pytest.raises(ValueError):
        apply_plan_patch(compact_plan(), {"camera_patches": [change]})


@pytest.mark.asyncio
async def test_invalid_camera_repair_stops_at_existing_retry_limit_and_does_not_generate():
    snapshot, data = single_source(), flat_plan()
    data["shot_cards"][0]["camera"] = [1, 2]
    llm = AsyncMock(side_effect=[{"text": json.dumps(data)}, {"text": json.dumps({"camera_patches": [{"output_index": 1, "panel_index": 1, "camera": {"lens_mm": 35}}]})}])
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", llm), patch.object(main, "generate_ai_image", new=AsyncMock()) as image:
        _, meta = await main.enrich_fashion_director_storyboard(snapshot)
    assert meta["status"] == "failed"
    assert llm.await_count == 2
    image.assert_not_awaited()
    assert "camera缺少明确字段" in meta["reason"]
