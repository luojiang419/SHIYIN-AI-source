import json
from unittest.mock import AsyncMock, patch

import pytest
import main
from canvas_core.lookbook_brief import workflow_defaults, effective_optics, bold_direction_active, DEFAULT_BOLD_DIRECTION
from tests.test_lookbook_two_stage import fixture, story_response
from tests.test_lookbook_optics_product import campaign


def test_default_workflow_enables_review_and_disables_legacy_repair():
    result = workflow_defaults({})
    assert result["lookbook_bold_editorial"] is True
    assert result["lookbook_quality_gate"] is True
    assert result["lookbook_auto_repair"] is False
    assert result["lookbook_max_retries"] == 0
    assert workflow_defaults({"lookbook_auto_repair": True, "lookbook_max_retries": 1})["lookbook_auto_repair"] is False
    disabled = {k: False for k in ("lookbook_bold_editorial", "lookbook_quality_gate", "lookbook_auto_repair")}
    assert all(workflow_defaults(disabled)[k] is False for k in disabled)


@pytest.mark.parametrize("instruction,wide", [
    ("主推牛仔裤", False), ("表情克制优雅", False), ("不要常规镜头", False),
    ("不用广角", False), ("只用85mm镜头", False),
    ("大胆使用广角", True),
])
def test_bold_direction_does_not_impose_a_lens_family(instruction, wide):
    assert ("wide" in effective_optics({"instruction": instruction, "lookbook_bold_editorial": True})) == wide


def test_semantic_camera_restraint_needs_real_user_evidence():
    options = {"instruction": "摄影保持克制", "lookbook_bold_editorial": True,
               "lookbook_story": {"camera_constraints": {"mode": "restrained", "quote": "摄影保持克制"}}}
    assert effective_optics(options) == set()
    assert not bold_direction_active(options)
    options["lookbook_story"]["camera_constraints"]["quote"] = "虚构的摄影限制"
    assert effective_optics(options) == set()
    assert bold_direction_active(options)


def test_trailing_comma_repair_preserves_quoted_content_and_does_not_invent_values():
    expected = {"text": 'quoted " ,} and ,]', "values": [1, 2]}
    raw = json.dumps(expected).replace('[1, 2]', '[1, 2,]')[:-1] + ',}'
    assert main._parse_lookbook_json(raw) == expected
    with pytest.raises(json.JSONDecodeError):
        main._parse_lookbook_json('{"missing": }')


@pytest.mark.asyncio
async def test_short_product_request_accepts_compressed_perspective_without_lens_repair():
    source = fixture(count=1, instruction="主推这条牛仔裤", lookbook_layout_selection={"preset_id": "grid-2x2"})
    source["options"].pop("lookbook_bold_editorial")
    story = story_response(count=1)
    story["wardrobe"].update(focus_mode="product", target="参考图牛仔裤")
    story["camera_intent"] = "利用丹宁廓形与墙面色块构成平面图形，后退压缩背景层次，以阴天柔光保留织纹。"
    cards, _ = campaign()
    good = {"campaign_bible": {"identity": "same person", "wardrobe": "reference jeans"}, "shot_cards": cards}
    for panel in good["shot_cards"][0]["panel_cards"]:
        panel["camera"].update(lens_mm=85, projection="rectilinear", distance_m=5,
                               perspective_effect="后退观察，裤腿体块与墙面色块层叠")
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(side_effect=[{"text": json.dumps(v)} for v in (story, good)])) as llm:
        result, meta = await main.prepare_lookbook_creation(source)
    assert not meta.get("failed_stage")
    assert llm.await_count == 2
    assert result["options"]["lookbook_bold_editorial"]
    assert result["options"]["lookbook_quality_gate"]
    assert result["options"]["lookbook_auto_repair"] is False
    assert "节点默认创作要求" in llm.call_args_list[0].args[0].message
    assert story["camera_intent"] in llm.call_args.args[0].system_prompt
    prompt, = main.lookbook_generation_prompts(result)
    assert story["camera_intent"] in prompt
    assert '"lens_mm":85' in prompt
    assert DEFAULT_BOLD_DIRECTION not in prompt
    assert "0.7m" not in prompt


@pytest.mark.asyncio
async def test_quality_does_not_repair_autonomous_camera_choice_into_wide_angle():
    from tests.test_lookbook_editorial import options
    source = fixture(count=1, **options())
    source["options"]["lookbook_bold_editorial"] = True
    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "test"}), patch.object(main, "canvas_llm", new=AsyncMock(return_value={"text": json.dumps({"passed": True, "score": 90})})) as llm:
        quality = await main.analyze_lookbook_outputs(source, ["/assets/output/grid.png"])
    assert quality["passed"]
    request = llm.call_args.args[0]
    assert "不因没有广角、鱼眼或硬光判弱" in request.system_prompt
    assert "0.7m" not in request.system_prompt
