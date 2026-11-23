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
    assert "完整保留头顶与鞋底" in prompt[:400]
    assert "完整脸部" in prompt
    assert prompt.count("第1格：") == 1
    assert prompt.count("第3格：") == 1
    assert "<image1>用于人物；<image2>用于商品" in prompt
    assert "不扩大为全身照" in prompt
    assert "SINGLE-FRAME HARD STOP" not in prompt
    assert "shot_size" not in prompt
    assert "完整脸部" not in framing_instruction(detail)


def test_qwen_optimizer_uses_rewritten_instruction_not_original_json():
    result = main.compile_image_prompt("换牛仔服", {"rewritten_prompt": "给<image1>中的人物换上靛蓝牛仔服，完整脸部保留。"}, [{"name": "人物"}], main.image_prompt_profile("local-qwen-image", main.LOCAL_QWEN_IMAGE_MODEL))
    assert result.startswith("给<image1>")
    assert "用户原始要求" not in result


def test_back_view_and_explicit_single_person_grid_do_not_conflict():
    back = {"camera": {"shot_size": "全身方图", "position": "人物正后方180°"}, "micro_expression": "面部不可见，不回头"}
    assert "完整脸部" not in framing_instruction(back)
    assert "不回头" in framing_instruction(back)
    side = {"camera": {"shot_size": "全身", "position": "人物左侧90°"}, "micro_expression": "侧脸视线水平出画"}
    assert framing_instruction(side).startswith("严格按指定侧面机位")
    assert "完整侧脸轮廓" in framing_instruction(side)
    assert "完整脸部" not in framing_instruction(side)
    snap = {"options": {"instruction": "同一位人物的正面、侧面、背面各一格", "lookbook_layout_intent": {"explicit": True, "rows": 1, "columns": 3, "panel_count": 3}}}
    prompt = lookbook_prompt(snap, {"panel_cards": [back]*3}, [{"lookbook_role": "人物"}])
    assert "总共3个人物形象" in prompt
    assert "同一格不并排展示多个角度" in prompt
    snap['options']['instruction'] = '两位模特的服装组图'
    assert "每格只出现" not in lookbook_prompt(snap, {"panel_cards": [back]*3}, [{"lookbook_role": "人物"}])


def test_qwen_lookbook_keeps_explicit_references_without_auto_detail_crops():
    refs = [{"url": "/subject.png", "role": "subject"}, {"url": "/coat.png", "role": "product"}]
    snapshot = {"count": 1, "size": "1024x1024", "quality": "medium", "inputs": refs, "options": {"instruction": "单人穿参考外套", "lookbook_shot_cards": [{"index": 1, "beat": "展示", "story_purpose": "展示服装", "continuity_in": "同一人物", "continuity_out": "保持服装", "camera": {"shot_size": "全身"}}]}}
    calls = []
    async def batch(**kwargs):
        calls.append(kwargs)
        return {"images": ["/output.png"], "image_items": [{"url": "/output.png"}]}
    with patch.object(main, "fashion_product_detail_references", side_effect=AssertionError("Qwen不追加派生裁图")), patch.object(main, "lookbook_generation_prompts", return_value=["frame"]), patch.object(main, "execute_ai_image_batch", side_effect=batch):
        result = asyncio.run(main.execute_lookbook_story_batch(snapshot, {"provider_id": "local-qwen-image", "model": "qwen-image-2.1"}))
    assert result['images'] == ['/output.png']
    assert [ref['url'] for ref in calls[0]['references']] == ['/subject.png', '/coat.png']


def test_qwen_grid_generates_one_view_per_cell_and_preserves_head_and_feet(tmp_path):
    panels = [{"camera": {"shot_size": "全身", "position": view}} for view in ("正前方", "正后方背面")]
    snapshot = {"size": "600x400", "quality": "medium", "options": {"instruction": "同一位人物的1行2列正背面组图", "lookbook_layout_intent": {"explicit": True, "rows": 1, "columns": 2, "panel_count": 2}, "lookbook_bible": {"wardrobe": "黑色外套"}}}
    calls, saved = [], []
    async def batch(**kwargs):
        calls.append(kwargs)
        width, height = map(int, kwargs['size'].split('x'))
        image = Image.new('RGB', (width, height), 'blue')
        image.paste('red', (0, 0, width, 20)); image.paste('green', (0, height-20, width, height))
        path = tmp_path / f'{len(calls)}.png'; image.save(path)
        return {'images': [str(path)], 'image_items': [{'qwen_prompt_adaptation': {'submitted_prompt': kwargs['prompt']}}]}
    async def save(image, **kwargs):
        saved.append(Image.open(BytesIO(base64.b64decode(image['value']))).copy())
        return '/result.png'
    with patch.object(main, 'execute_ai_image_batch', side_effect=batch), patch.object(main, 'output_file_from_url', side_effect=lambda url: url), patch.object(main, 'save_ai_image_to_output', side_effect=save):
        result = asyncio.run(main.execute_qwen_lookbook_grid(snapshot, {'provider_id': 'local-qwen-image', 'model': 'qwen-image-2.1'}, {'panel_cards': panels}, []))
    assert len(calls) == 2
    assert all('1行2列' not in call['prompt'] for call in calls)
    assert '完整脸部' not in calls[1]['prompt']
    assert saved[0].size == (600, 400)
    for x in (150, 450):
        assert saved[0].getpixel((x, 0)) == (255, 0, 0)
        assert saved[0].getpixel((x, 399)) == (0, 128, 0)
    assert len(result['image_items'][0]['qwen_prompt_adaptation']['submitted_prompts']) == 2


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
        if request.method == 'GET':
            return httpx.Response(200, json={"data": []})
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


def test_native_service_edit_keeps_real_two_k_and_marks_four_k_export(tmp_path):
    path = tmp_path/'portrait.png'; Image.new('RGB', (1024, 2048), 'red').save(path)
    provider = {'id': 'local-qwen-image', 'base_url': 'http://127.0.0.1:8192'}
    client_type = httpx.AsyncClient
    for requested, expected_native in (('2048x2048', True), ('4096x4096', False)):
        observed = {}
        def handle(request):
            if request.method == 'GET':
                return httpx.Response(200, json={'data': [{'id': main.LOCAL_QWEN_IMAGE_MODEL, 'qwen_native_resolution': {'version': 1, 'max_pixels': 2048*2048, 'max_edge': 4096, 'reference_canvas': True}}]})
            body = BytesParser(policy=default).parsebytes(b'Content-Type: '+request.headers['content-type'].encode()+b'\r\n\r\n'+request.content)
            for part in body.iter_parts():
                name = part.get_param('name', header='content-disposition')
                if name == 'size': observed['size'] = part.get_payload(decode=True).decode()
                if name == 'image': observed['reference_size'] = Image.open(BytesIO(part.get_payload(decode=True))).size
            image = Image.new('RGB', (2048, 2048), 'blue'); image.paste('red', (0,0,2048,20)); image.paste('green', (0,2028,2048,2048))
            buffer=BytesIO(); image.save(buffer, format='PNG')
            return httpx.Response(200, json={'data': [{'b64_json': base64.b64encode(buffer.getvalue()).decode(), 'sampling_size': '2048x2048', 'native_resolution': True}]})
        with patch.object(main, 'get_api_provider', return_value=provider), patch.object(main, 'output_file_from_url', return_value=str(path)), patch.object(main.httpx, 'AsyncClient', side_effect=lambda **kw: client_type(transport=httpx.MockTransport(handle), **kw)):
            _,raw=asyncio.run(main.generate_ai_image('完整全身',requested,'high',main.LOCAL_QWEN_IMAGE_MODEL,[{'url':'/portrait.png','kind':'image'}],provider_id='local-qwen-image'))
        assert observed == {'size':'2048x2048','reference_size':(2048,2048)}
        final=Image.open(BytesIO(base64.b64decode(raw['data'][0]['b64_json'])))
        assert final.size == tuple(map(int, requested.split('x')))
        assert final.getpixel((final.width//2,0)) == (255,0,0)
        assert final.getpixel((final.width//2,final.height-1)) == (0,128,0)
        assert raw['qwen_prompt_adaptation']['sampling_size'] == '2048x2048'
        assert raw['qwen_prompt_adaptation']['native_resolution'] is expected_native


def test_native_two_k_default_requires_verified_service_capability():
    provider={'id':'local-qwen-image','base_url':'http://127.0.0.1:8192','_qwen_native_resolution':{'max_pixels':2048*2048}}
    fields=main.build_image_param_fields('api',provider,main.LOCAL_QWEN_IMAGE_MODEL)
    assert fields[0]['default']['resolution'] == '2k'
    assert next(f for f in fields if f['key']=='quality')['default'] == 'high'
    provider.pop('_qwen_native_resolution')
    assert main.build_image_param_fields('api',provider,main.LOCAL_QWEN_IMAGE_MODEL)[0]['default']['resolution']=='1k'
    assert local_edit_request_size('1344x576',max_edge=4096,max_pixels=2048*2048)=='1344x576'
    assert local_edit_request_size('4096x4096',max_edge=4096,max_pixels=2048*2048)=='2048x2048'
