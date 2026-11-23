import copy
import json
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest

import main
from canvas_core.lookbook_brief import STORY_SYSTEM, story_handoff, normalize_story, photographic_shot
from canvas_core.lookbook_creativity import validate_image_designs
from canvas_core.lookbook_photography import PHOTOGRAPHY_METHODS
from tests.test_lookbook_two_stage import fixture, story_response, shots_response


def repeated_views():
    shots = shots_response(9)["shot_cards"]
    for index, shot in enumerate(shots):
        shot["camera"].update(lens_mm=35 + index * 5, distance_m=2 + index / 10,
                             position=f"第{index}处不同机位", visible_geometry="正侧背轮换")
        shot["image_design"].update(body_state="standing", frame_pattern="offset")
        shot["composition_risk"] = 5
    return shots


def options(**values):
    return {"lookbook_story": normalize_story(story_response(), 1), "lookbook_bold_editorial": True, **values}


def test_front_side_back_different_words_lenses_and_risk_scores_still_repeat():
    with pytest.raises(ValueError, match="系列构图重复"):
        validate_image_designs(repeated_views(), options())


def test_diversity_comes_from_actual_design_without_a_lens_or_pose_menu():
    shots = repeated_views()
    for shot in shots[:5]:
        shot["image_design"]["body_state"] = "seated"
        shot["image_design"]["frame_pattern"] = "graphic"
    with pytest.raises(ValueError, match="系列构图重复"):
        validate_image_designs(shots, options())  # 单纯用另一种姿势重复五次也不成立。
    shots[0]["image_design"]["frame_pattern"] = "occluded"
    validate_image_designs(shots, options())


@pytest.mark.parametrize("instruction", ["统一站姿，同一构图", "fixed pose, same framing"])
def test_explicit_repeated_pose_is_respected(instruction):
    validate_image_designs(repeated_views(), options(instruction=instruction))


def test_restrained_direction_does_not_force_different_body_states():
    value = options()
    value["lookbook_story"]["camera_constraints"] = {"mode": "restrained"}
    validate_image_designs(repeated_views(), value)


def test_duplicated_visible_idea_cannot_pass_using_only_changed_numbers():
    shots = repeated_views()
    shots[0]["image_design"]["visible_idea"] = "画面1：身体平行海平线站立"
    shots[1]["image_design"]["visible_idea"] = "画面2：身体平行海平线站立"
    with pytest.raises(ValueError, match="重复同一画面命题"):
        validate_image_designs(shots, options())


def test_creative_concept_is_required_and_method_menu_is_not_injected_twice():
    value = story_response()
    value.pop("creative_concept")
    with pytest.raises(ValueError, match="creative_concept"):
        normalize_story(value, 1)
    assert PHOTOGRAPHY_METHODS not in STORY_SYSTEM
    handoff = story_handoff(options())
    assert PHOTOGRAPHY_METHODS not in handoff
    assert '"beats"' not in handoff
    assert "30 degrees" not in handoff


def test_new_creative_revision_invalidates_cache_but_unchanged_retry_can_reuse():
    value = fixture(**options())
    signature = main.lookbook_context_signature(value)
    value["options"].update(lookbook_context_signature=signature, lookbook_shot_cards=shots_response()["shot_cards"])
    _, invalid = main.invalidate_stale_lookbook_context(value)
    assert not invalid
    value["options"]["lookbook_creative_revision"] = 1
    reset, invalid = main.invalidate_stale_lookbook_context(value)
    assert invalid and "lookbook_story" not in reset["options"]
    assert "lookbook_shot_cards" not in reset["options"]


def test_image_model_receives_visible_picture_not_internal_classifications():
    shot = repeated_views()[0]
    compiled = photographic_shot(shot)
    assert shot["image_design"]["visible_idea"] in compiled
    assert "body_state" not in compiled and "frame_pattern" not in compiled
    from canvas_core.qwen_image_prompt import lookbook_prompt
    prompt = lookbook_prompt({"options": {}}, {"panel_cards": [shot]}, [])
    assert shot["image_design"]["visible_idea"] in prompt


@pytest.mark.asyncio
async def test_gemini_lookbook_keeps_final_picture_instruction_after_reference_labels():
    captured = {}
    class Response:
        def raise_for_status(self):
            pass
        def json(self):
            return {}
    class Client:
        async def __aenter__(self):
            return self
        async def __aexit__(self, *args):
            pass
        async def post(self, endpoint, **kwargs):
            captured.update(kwargs["json"])
            return Response()
    refs = [{"url": "/assets/input/person.png", "role": "subject", "label": "人物", "lookbook_role": "人物"}]
    with patch.object(main.httpx, "AsyncClient", return_value=Client()), patch.object(main, "api_headers", return_value={}), patch.object(main, "gemini_reference_part", return_value={"inlineData": {"data": "test"}}), patch.object(main, "extract_image", return_value={}):
        await main.generate_gemini_provider_image("九格海岸新画面，牛仔外套", "2048x1152", "gemini-3-pro-image-preview", refs, {"base_url": "https://example.test"})
    parts = captured["contents"][0]["parts"]
    assert "人物" in parts[0]["text"]
    assert "inlineData" in parts[1]
    assert parts[-1] == {"text": "九格海岸新画面，牛仔外套"}


def test_compiled_director_does_not_require_a_second_redundant_render_prompt():
    from canvas_core.fashion_director import normalize_plan, planning_message
    from tests.test_fashion_director import plan
    from canvas_core.lookbook_story import resolve_lookbook_layout_intent
    layout = resolve_lookbook_layout_intent("", {"preset_id": "grid-3x3"}, "16:9")
    data = plan()
    data["shot_cards"][0].pop("render_prompt")
    _, cards = normalize_plan(data, 1, layout, compiled=True)
    assert cards[0]["render_prompt"] == ""
    message = planning_message(fixture(**options()), layout)
    schema = json.loads(message.split("JSON 结构：")[-1])
    assert "render_prompt" not in schema["shot_cards"][0]


def test_identity_crop_uses_only_original_person_pixels_and_preserves_reference_order(tmp_path):
    from PIL import Image
    source = tmp_path / "person.png"
    image = Image.new("RGB", (200, 400), "navy")
    image.paste("gold", (50, 20, 150, 140))
    image.save(source)
    references = [{"url": "/assets/input/person.png", "lookbook_role": "人物"}, {"url": "/assets/input/location.png", "lookbook_role": "场景"}]
    snapshot = {"inputs": references, "options": {"lookbook_story": {"identity_regions": [
        {"reference_index": 1, "box": [.25, .05, .75, .35]},
        {"reference_index": 2, "box": [0, 0, 1, 1]},
    ]}}}
    with patch.object(main, "OUTPUT_OUTPUT_DIR", str(tmp_path)), patch.object(main, "output_file_from_url", return_value=str(source)):
        result = main.lookbook_identity_detail_references(snapshot, references, 4)
    assert result[:2] == references and len(result) == 3
    assert result[-1]["role"] == "model_identity"
    crop = Image.open(tmp_path / Path(result[-1]["url"]).name)
    assert crop.size == (100, 120)
    assert crop.tobytes() == image.crop((50, 20, 150, 140)).tobytes()
    # 无剩余位置时不挤掉原图；场景中的人物不能被提升为身份来源。
    with patch.object(main, "OUTPUT_OUTPUT_DIR", str(tmp_path)):
        assert main.lookbook_identity_detail_references(snapshot, references, 2) == references


def test_cast_and_allowed_wardrobe_change_precede_individual_picture_directions():
    from canvas_core.lookbook_brief import editorial_generation_prompt
    shot = repeated_views()[0]
    prompt = editorial_generation_prompt("仅换牛仔外套", {"identity": "原人物的金色长发和面部几何", "wardrobe": "保持浅蓝阔腿裤与圆扣腰带，仅替换豹纹外套"}, shot, [], {})
    assert prompt.index("保持浅蓝阔腿裤") < prompt.index("PANEL 1")
    assert "Change only the garments/appearance explicitly requested" in prompt


def test_reimagine_keeps_original_input_parameters_and_images_but_drops_plan():
    module = Path(__file__).resolve().parents[1] / "static/js/canvas-lookbook-node.js"
    script = """
global.window={};global.document={addEventListener:()=>{}};global.localStorage={getItem:()=>null};
require(MODULE);
const n={lookbookPrompt:'自动故事',lookbookStoryInput:'南法度假，牛仔外套',lookbookStory:{ad_brief:'自动故事',creative_concept:{premise:'门洞站姿'}},lookbookShotCards:[{}],lookbookBible:{old:true},lookbookContextSignature:'old',count:1,aspectRatio:'16:9',generatedOutputs:['old.png']};
window.CanvasLookbookNode.reimagine(n);
if(n.lookbookPrompt!=='南法度假，牛仔外套'||n.lookbookStory!==null||n.lookbookShotCards.length||n.lookbookContextSignature)throw Error('旧故事未清理');
if(n.count!==1||n.aspectRatio!=='16:9'||n.generatedOutputs[0]!=='old.png'||n.lookbookPreviousConcept!=='门洞站姿'||n.lookbookCreativeRevision!==1)throw Error('设置或作品被改变');
n.running=true;const before=JSON.stringify(n);window.CanvasLookbookNode.reimagine(n);if(JSON.stringify(n)!==before)throw Error('运行中被清空');
""".replace("MODULE", json.dumps(str(module)))
    subprocess.run(["node", "-e", script], check=True, capture_output=True)
