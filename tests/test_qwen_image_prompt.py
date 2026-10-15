import asyncio
import base64
from email.parser import BytesParser
from email.policy import default
from io import BytesIO
from unittest.mock import patch

import httpx
from PIL import Image
import main
from canvas_core.qwen_image_prompt import align_reference_canvas, framing_instruction, is_qwen21, lookbook_prompt, local_edit_request_size, restore_requested_size


def test_model_switch_uses_qwen_profile_only_for_21():
    for model in ("qwen-image-2.1-UC-Q6_K.gguf", "Qwen-Image-2.1", "qwen2.1"):
        assert is_qwen21(model)
        assert main.image_prompt_profile("custom", model)["id"] == "qwen-image-2.1"
    for model in ("qwen-image-edit-2511", "gemini-3-pro-image-preview", "flux"):
        assert not is_qwen21(model)
        assert main.image_prompt_profile("custom", model)["id"] == "nano-banana-gemini-image"


def test_reference_canvas_contains_head_and_feet_without_stretch_or_crop(tmp_path):
    path = tmp_path / "person.png"
    source = Image.new("RGB", (100, 200), "blue")
    source.paste((255, 0, 0), (0, 0, 100, 20))
    source.paste((0, 255, 0), (0, 180, 100, 200))
    source.save(path)
    for size, expected in (("200x200", (200, 200)), ("600x200", (600, 200))):
        result = Image.open(BytesIO(align_reference_canvas(str(path), size)))
        assert result.size == expected
        assert result.getpixel((expected[0]//2, 5)) == (255, 0, 0)
        assert result.getpixel((expected[0]//2, 195)) == (0, 255, 0)
        assert result.getpixel((0, 0)) == (255, 0, 0)
        assert result.getpixel((expected[0]//2-50, 100)) == (0, 0, 255)
    assert align_reference_canvas(str(path), "100x200") is None
    assert Image.open(path).size == (100, 200)


def test_local_edit_resolution_budget_and_final_size_preserve_all_edges():
    import base64
    assert local_edit_request_size("1344x576") == "1024x439"
    assert local_edit_request_size("512x1024") == "512x1024"
    source = Image.new("RGB", (1024, 439), "blue")
    source.paste((255, 0, 0), (0, 0, 1024, 30))
    source.paste((0, 255, 0), (0, 410, 1024, 439))
    buf = BytesIO(); source.save(buf, format="PNG")
    raw = {"data": [{"b64_json": base64.b64encode(buf.getvalue()).decode()}]}
    restore_requested_size(raw, "1344x576")
    final = Image.open(BytesIO(base64.b64decode(raw["data"][0]["b64_json"])))
    assert final.size == (1344, 576)
    assert final.getpixel((600, 0)) == (255, 0, 0)
    assert final.getpixel((600, 575)) == (0, 255, 0)


def test_lookbook_compiles_each_panel_and_keeps_intentional_detail():
    full = {"camera": {"shot_size": "全身带环境"}, "action_chain": "沿街行走", "composition": "人物偏右"}
    detail = {"camera": {"shot_size": "面料细节特写"}, "product_focus": "袖口斜纹"}
    snap = {"options": {"instruction": "牛仔服组图", "lookbook_layout_intent": {"explicit": True, "rows": 1, "columns": 3, "panel_count": 3}, "lookbook_bible": {"wardrobe": "靛蓝牛仔服", "environment": "城市街道"}}}
    prompt = lookbook_prompt(snap, {"panel_cards": [full, detail, full]}, [{"lookbook_role": "人物"}, {"lookbook_role": "商品"}])
    assert "1行3列" in prompt
    assert "第3格" in prompt
    assert "完整脸部" in prompt[:400]
    assert "<image1>用于人物；<image2>用于商品" in prompt
    assert "不扩大为全身照" in prompt
    assert "SINGLE-FRAME HARD STOP" not in prompt
    assert "shot_size" not in prompt
    assert "完整脸部" not in framing_instruction(detail)


def test_qwen_optimizer_uses_rewritten_instruction_not_original_json():
    result = main.compile_image_prompt("换牛仔服", {"rewritten_prompt": "给<image1>中的人物换上靛蓝牛仔服，完整脸部保留。"}, [{"name": "人物"}], main.image_prompt_profile("local-qwen-image", main.LOCAL_QWEN_IMAGE_MODEL))
    assert result.startswith("给<image1>")
    assert "用户原始要求" not in result


def test_optimizer_automatically_selects_t2i_or_edit_guidance_for_qwen():
    for references in ([], [{"url": "/person.png", "name": "人物"}]):
        captured = {}

        async def request(transport, messages, **kwargs):
            captured["system"] = messages[0]["content"]
            return {"choices": [{"message": {"content": '{"rewritten_prompt":"A complete person inside the frame.","wh_ratio":"1:1"}'}}]}

        with patch.object(main, "configured_image_prompt_optimizer_route", return_value={"provider_id": "test", "model": "vision"}), patch.object(main, "resolve_chat_transport", return_value={"model": "vision", "protocol": "chat_completions", "provider": {"id": "test"}}), patch.object(main, "reference_to_data_url", return_value="data:image/png;base64,abc"), patch.object(main, "request_llm_json", side_effect=request):
            result = asyncio.run(main.optimize_image_prompt("人物全身", "local-qwen-image", main.LOCAL_QWEN_IMAGE_MODEL, references, optimizer_web_search=False))
        assert result["metadata"]["profile_id"] == "qwen-image-2.1"
        assert result["metadata"]["status"] == "optimized"
        assert result["prompt"] == "A complete person inside the frame."
        assert ("当前有参考图" in captured["system"]) == bool(references)
        assert "统一使用 Nano Banana Pro" not in captured["system"]


def test_qwen_quality_check_explicitly_rejects_unplanned_head_crop():
    captured = {}

    async def check(request):
        captured["system"] = request.system_prompt
        return {"text": '{"passed":false,"score":60,"weak_indices":[0],"issues":["裁脸"],"corrections":{},"summary":"不完整"}'}

    with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "test", "model": "vision"}), patch.object(main, "canvas_llm", side_effect=check):
        result = asyncio.run(main.analyze_lookbook_outputs({"model": main.LOCAL_QWEN_IMAGE_MODEL, "inputs": [], "options": {}}, ["/missing.png"]))
    assert "任何意外裁头、裁脸或裁脚" in captured["system"]
    assert "score不得达到82" in captured["system"]
    assert not result["passed"]


def test_actual_edit_payload_aligns_first_reference_and_records_sent_prompt(tmp_path):
    path = tmp_path / "portrait.png"
    Image.new("RGB", (200, 400), "red").save(path)
    observed = {}
    client_type = httpx.AsyncClient

    def handle(request):
        body = BytesParser(policy=default).parsebytes(b"Content-Type: " + request.headers["content-type"].encode() + b"\r\n\r\n" + request.content)
        for part in body.iter_parts():
            name = part.get_param("name", header="content-disposition")
            if name == "image":
                observed.setdefault("images", []).append(Image.open(BytesIO(part.get_payload(decode=True))).size)
            if name == "size":
                observed["size"] = part.get_payload(decode=True).decode()
            if name == "prompt":
                observed["prompt"] = part.get_payload(decode=True).decode()
        generated = BytesIO()
        Image.new("RGB", (1024, 439), "blue").save(generated, format="PNG")
        return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(generated.getvalue()).decode()}]})

    provider = {"id": "local-qwen-image", "base_url": "http://127.0.0.1:8192", "protocol": "openai"}
    with patch.object(main, "get_api_provider", return_value=provider), patch.object(main, "output_file_from_url", return_value=str(path)), patch.object(main.httpx, "AsyncClient", side_effect=lambda **kw: client_type(transport=httpx.MockTransport(handle), **kw)):
        _, raw = asyncio.run(main.generate_ai_image("完整全身与脸部", "1344x576", "low", main.LOCAL_QWEN_IMAGE_MODEL, [{"url": "/person.png", "kind": "image"}], provider_id="local-qwen-image"))
    assert observed["images"] == [(1344, 576)]
    assert observed["size"] == "1024x439"
    assert Image.open(BytesIO(base64.b64decode(raw["data"][0]["b64_json"]))).size == (1344, 576)
    assert raw["qwen_prompt_adaptation"]["reference_canvas_aligned"]
    assert raw["qwen_prompt_adaptation"]["submitted_prompt"] == observed["prompt"]
    assert "完整全身与脸部" in observed["prompt"]
