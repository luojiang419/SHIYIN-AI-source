import asyncio
import json
import unittest
from unittest.mock import patch

import main
from canvas_core.lookbook_story import (
    LOOKBOOK_MAX_COUNT,
    build_lookbook_shot_prompt,
    enforce_lookbook_story_rhythm_contract,
    enforce_lookbook_shot_scale_contract,
    lookbook_story_rhythm_contract,
    lookbook_shot_scale_contract,
    lookbook_layout_output_aspect_ratio,
    normalize_lookbook_layout_selection,
    normalize_lookbook_shot_cards,
    normalize_ai_lookbook_settings,
    parse_explicit_lookbook_settings,
    parse_lookbook_layout_intent,
    resolve_lookbook_layout_intent,
    resolve_lookbook_settings,
)


class LookbookStoryContractTests(unittest.TestCase):
    def test_story_agent_plan_uses_two_stage_flow_for_legacy_nodes_too(self):
        legacy = main.build_lookbook_agent_plan({
            "operation": "universal",
            "count": 4,
            "options": {"prompt_policy": "lookbook"},
        })
        self.assertEqual([item["id"] for item in legacy["stages"]], [
            "story-writing", "web-search", "storyboard", "prompt-compile", "generation"
        ])
        story = main.build_lookbook_agent_plan({
            "operation": "universal",
            "count": 20,
            "options": {"prompt_policy": "lookbook", "lookbook_mode": "story-campaign"},
        })
        self.assertEqual(story["mode"], "story-campaign")
        self.assertEqual(story["generation_settings"]["count"], 20)
        self.assertIn("storyboard", [item["id"] for item in story["stages"]])

    def test_explicit_chinese_settings_are_extracted(self):
        parsed = parse_explicit_lookbook_settings(
            "生成二十张16:9、4K、高质量的故事分镜图，模特在雨夜从地铁站走到书店。"
        )
        self.assertEqual(parsed["values"], {
            "count": 20,
            "aspect_ratio": "16:9",
            "resolution": "4k",
            "quality": "high",
        })

    def test_brief_count_overrides_node_and_saved_manual_count(self):
        resolved = resolve_lookbook_settings(
            "生成20张16:9的故事分镜图",
            node_settings={"count": 4, "aspect_ratio": "1:1", "resolution": "2k", "quality": "high"},
        )
        self.assertEqual(resolved["values"]["count"], 20)
        self.assertEqual(resolved["values"]["aspect_ratio"], "16:9")
        self.assertEqual(resolved["sources"]["count"], "brief")
        manual = resolve_lookbook_settings(
            "生成20张16:9的故事分镜图",
            node_settings={"count": 4},
            manual_overrides={"count": 6},
        )
        self.assertEqual(manual["values"]["count"], 20)
        self.assertEqual(manual["sources"]["count"], "brief")

    def test_ai_settings_fill_visual_parameters_without_changing_delivery_count(self):
        ai = normalize_ai_lookbook_settings({
            "settings": {"count": 8, "aspect_ratio": "横版", "resolution": "高清", "quality": "premium"},
            "rationale": "完整故事需要足够镜头",
        })
        self.assertEqual(ai["count"], 8)
        self.assertEqual(ai["aspect_ratio"], "16:9")
        self.assertEqual(ai["resolution"], "2k")
        self.assertEqual(ai["quality"], "high")
        resolved = resolve_lookbook_settings("做一套完整的时装故事大片", ai_settings=ai)
        self.assertEqual(resolved["values"]["count"], 4)
        self.assertEqual(resolved["sources"]["count"], "node")
        explicit = resolve_lookbook_settings("生成20张9:16的4K故事图", ai_settings=ai)
        self.assertEqual(explicit["values"]["count"], 20)
        self.assertEqual(explicit["values"]["aspect_ratio"], "9:16")
        self.assertEqual(explicit["values"]["resolution"], "4k")
        self.assertEqual(explicit["sources"]["count"], "brief")

    def test_story_count_is_bounded_to_twenty(self):
        self.assertEqual(LOOKBOOK_MAX_COUNT, 20)
        with self.assertRaisesRegex(ValueError, "1 到 20"):
            resolve_lookbook_settings("生成21张故事图")

    def test_story_task_snapshot_uses_brief_settings_before_generation(self):
        payload = main.EcommerceTaskRequest(
            operation="universal",
            mode="standard",
            inputs=[],
            options={
                "prompt_policy": "lookbook",
                "lookbook_mode": "story-campaign",
                "instruction": "生成20张16:9、4K的连续故事分镜图",
            },
            provider_id="shiying",
            model="gemini-3-pro-image-preview",
            # 模拟旧前端默认值；brief 应覆盖默认值。
            aspect_ratio="16:9",
            resolution="2k",
            quality="high",
            count=4,
        )
        provider = {"id": "shiying", "name": "shiying", "enabled": True, "image_models": ["gemini-3-pro-image-preview"]}
        with (
            patch.object(main, "configured_ecommerce_providers", return_value=[provider]),
            patch.object(main, "validate_ecommerce_local_inputs", return_value=([], (1024, 1024))),
        ):
            snapshot = main.prepare_ecommerce_request(payload)
        self.assertEqual(snapshot["count"], 20)
        self.assertEqual(snapshot["aspect_ratio"], "16:9")
        self.assertEqual(snapshot["resolution"], "4k")
        self.assertEqual(snapshot["options"]["lookbook_brief_parse"]["sources"]["count"], "brief")
        self.assertFalse(snapshot["options"]["lookbook_search"])
        self.assertEqual(snapshot["options"]["lookbook_layout_intent"]["mode"], "single-frame")

    def test_story_task_keeps_cell_ratio_while_row_layout_uses_wide_api_canvas(self):
        payload = main.EcommerceTaskRequest(
            operation="universal",
            mode="standard",
            inputs=[],
            options={
                "prompt_policy": "lookbook",
                "lookbook_mode": "story-campaign",
                "instruction": "生成一组美术馆时装画面",
                "lookbook_cell_aspect_ratio": "16:9",
                "lookbook_layout_selection": {"preset_id": "row-3", "gap": 1},
            },
            provider_id="shiying",
            model="gemini-3-pro-image-preview",
            aspect_ratio="16:9",
            resolution="2k",
            quality="high",
            count=1,
        )
        provider = {"id": "shiying", "name": "shiying", "enabled": True, "image_models": ["gemini-3-pro-image-preview"]}
        with (
            patch.object(main, "configured_ecommerce_providers", return_value=[provider]),
            patch.object(main, "validate_ecommerce_local_inputs", return_value=([], (1024, 1024))),
        ):
            snapshot = main.prepare_ecommerce_request(payload)
        self.assertEqual(snapshot["aspect_ratio"], "21:9")
        self.assertEqual(snapshot["options"]["lookbook_cell_aspect_ratio"], "16:9")
        self.assertEqual(snapshot["options"]["lookbook_layout_intent"]["panel_count"], 3)
        self.assertEqual(snapshot["options"]["lookbook_layout_intent"]["gap_id"], "thin")

    def test_shot_cards_require_exact_order_and_continuity(self):
        cards = [
            {
                "index": 1,
                "beat": "开场",
                "story_purpose": "建立空间",
                "continuity_in": "故事开始",
                "continuity_out": "人物走向右侧",
            },
            {
                "index": 2,
                "beat": "发展",
                "story_purpose": "推进动作",
                "continuity_in": "接上人物走向右侧",
                "continuity_out": "人物停在门口",
            },
        ]
        normalized = normalize_lookbook_shot_cards(cards, 2)
        self.assertEqual([item["index"] for item in normalized], [1, 2])
        with self.assertRaisesRegex(ValueError, "数量不一致"):
            normalize_lookbook_shot_cards(cards[:1], 2)

    def test_shot_prompt_contains_single_frame_and_continuity_locks(self):
        prompt = build_lookbook_shot_prompt(
            "一个人在雨夜去书店",
            {"wardrobe": "黑色风衣"},
            {
                "index": 3,
                "beat": "转折",
                "story_purpose": "听见朋友呼喊后回头",
                "continuity_in": "右手仍持纸袋",
                "continuity_out": "视线转向街角",
                "emotion_state": "惊讶后释然",
                "objective": "确认朋友位置",
                "action_chain": "先听见声音，随后转身并收紧手指，最后停在半步余势中",
                "micro_expression": "眼睑短暂抬起，嘴角一侧放松",
                "weight_and_contact": "右脚承重，左脚尚未完全落地，纸袋产生牵引褶皱",
            },
            ["人物·model.png", "场景·street.png"],
        )
        self.assertIn("exactly one standalone full-bleed", prompt)
        self.assertIn("story frame 3", prompt)
        self.assertIn("CONTINUITY RULE", prompt)
        self.assertIn("人物·model.png", prompt)
        self.assertIn("emotion_state", prompt)
        self.assertIn("惊讶后释然", prompt)
        self.assertIn("RHYTHM LOCK", prompt)

    def test_independent_series_prompt_has_joint_editorial_quality_bar(self):
        prompt = build_lookbook_shot_prompt(
            "生成9张16:9时尚广告故事画面",
            {"wardrobe": "蓝色牛仔裤", "scene": "明亮通透的地铁车厢"},
            {"index": 4, "series_count": 9, "beat": "发展", "story_purpose": "人物寻找座位", "continuity_in": "刚进入车厢", "continuity_out": "手扶住车门"},
        )
        self.assertIn("SERIES QUALITY ANCHOR (9 independent frames)", prompt)
        self.assertIn("publication-grade quality", prompt)
        self.assertIn("never draw a grid", prompt)

    def test_six_frame_story_uses_only_one_environmental_wide_and_forces_close_variation(self):
        plan = lookbook_shot_scale_contract(6)
        self.assertEqual(len(plan), 6)
        self.assertIn("wide establishing", plan[0]["shot_size"])
        self.assertNotIn("wide", plan[1]["shot_size"])
        self.assertIn("waist-up", plan[3]["shot_size"])
        self.assertIn("tight action close-up", plan[4]["shot_size"])
        self.assertIn("medium hero", plan[5]["shot_size"])

    def test_story_rhythm_contract_scales_without_repeating_a_four_frame_template(self):
        for count in range(1, 21):
            rhythm = lookbook_story_rhythm_contract(count)
            self.assertEqual(len(rhythm), count)
            self.assertEqual([item["index"] for item in rhythm], list(range(1, count + 1)))
            self.assertTrue(all(item["rhythm_role"] for item in rhythm))
        self.assertEqual([item["rhythm_role"] for item in lookbook_story_rhythm_contract(3)], ["建立目标", "事件转折", "结果收束"])
        nine = lookbook_story_rhythm_contract(9)
        self.assertEqual([item["index"] for item in nine if item["anchor"]], [1, 4, 9])
        self.assertEqual(nine[3]["rhythm_role"], "事件转折")
        self.assertEqual(nine[-2]["rhythm_role"], "产品证明")

    def test_story_rhythm_is_written_to_each_shot_card(self):
        cards = [
            {"index": index, "beat": "发展", "story_purpose": "推进", "continuity_in": "承接", "continuity_out": "继续"}
            for index in range(1, 6)
        ]
        enforced = enforce_lookbook_story_rhythm_contract(cards, 5)
        self.assertEqual(enforced[2]["rhythm_lock"]["rhythm_role"], "事件转折")
        self.assertIn("transition_rule", enforced[2]["rhythm_lock"])

    def test_shot_scale_contract_overrides_ai_wide_repetition_and_reaches_final_prompt(self):
        cards = [
            {"index": index, "beat": "发展", "story_purpose": "推进", "continuity_in": "承接", "continuity_out": "继续", "camera": {"shot_size": "wide full body"}}
            for index in range(1, 7)
        ]
        enforced = enforce_lookbook_shot_scale_contract(cards, 6)
        self.assertIn("tight action close-up", enforced[4]["camera"]["shot_size"])
        prompt = build_lookbook_shot_prompt("两个女牛仔跳舞", {}, enforced[4])
        self.assertIn("MANDATORY SHOT-SCALE LOCK", prompt)
        self.assertIn("never owns the original camera position", prompt)

    def test_layout_requires_explicit_user_intent_and_negation_stays_single_frame(self):
        self.assertFalse(parse_lookbook_layout_intent("生成四张连续故事大片")['explicit'])
        self.assertFalse(parse_lookbook_layout_intent("生成四张图片，不要拼图或九宫格")['explicit'])
        intent = parse_lookbook_layout_intent("请生成一张4宫格杂志排版拼图，四格要有统一故事")
        self.assertTrue(intent['explicit'])
        self.assertEqual(intent['mode'], 'editorial-layout')

    def test_layout_picker_normalizes_rows_columns_gap_and_panel_limit(self):
        row = normalize_lookbook_layout_selection({"preset_id": "row-3", "gap": 0})
        self.assertEqual((row["rows"], row["columns"], row["panel_count"]), (1, 3, 3))
        self.assertEqual(row["gap_id"], "none")
        custom = normalize_lookbook_layout_selection({"preset_id": "custom", "rows": 4, "columns": 5, "gap": 3})
        self.assertEqual(custom["panel_count"], 20)
        self.assertEqual(custom["gap_label"], "宽间距")
        with self.assertRaisesRegex(ValueError, "最多包含 20"):
            normalize_lookbook_layout_selection({"preset_id": "custom", "rows": 5, "columns": 5, "gap": 1})

    def test_layout_output_ratio_uses_cell_ratio_and_nearest_api_canvas(self):
        self.assertEqual(lookbook_layout_output_aspect_ratio("16:9", 2, 2), "16:9")
        self.assertEqual(lookbook_layout_output_aspect_ratio("16:9", 3, 3), "16:9")
        self.assertEqual(lookbook_layout_output_aspect_ratio("16:9", 1, 3), "21:9")
        self.assertEqual(lookbook_layout_output_aspect_ratio("16:9", 3, 1), "9:16")

    def test_picker_layout_overrides_text_and_carries_gap_contract(self):
        intent = resolve_lookbook_layout_intent(
            "生成独立时装画面，不要九宫格",
            {"preset_id": "grid-2x2", "gap": 2},
            "16:9",
        )
        self.assertTrue(intent["explicit"])
        self.assertEqual((intent["rows"], intent["columns"], intent["panel_count"]), (2, 2, 4))
        self.assertEqual(intent["gap_id"], "standard")
        self.assertEqual(intent["output_aspect_ratio"], "16:9")

    def test_picker_single_frame_can_explicitly_disable_text_layout(self):
        intent = resolve_lookbook_layout_intent(
            "请生成九宫格",
            {"preset_id": "single-frame", "gap": 1},
            "16:9",
        )
        self.assertFalse(intent["explicit"])
        self.assertTrue(intent["forced"])
        self.assertEqual(intent["mode"], "single-frame")

    def test_shot_prompt_authorizes_only_requested_editorial_layout(self):
        layout_prompt = build_lookbook_shot_prompt(
            "请生成一张4宫格杂志排版拼图，展示一段城市故事",
            {"palette": "黑白与红色"},
            {"index": 1, "beat": "开场", "story_purpose": "建立人物目标", "continuity_in": "故事开始", "continuity_out": "走向街角"},
        )
        self.assertIn("EDITORIAL-LAYOUT AUTHORIZATION", layout_prompt)
        self.assertIn("top-tier fashion magazine", layout_prompt)
        self.assertNotIn("SINGLE-FRAME HARD STOP", layout_prompt)

    def test_structured_layout_prompt_has_exact_grid_gap_and_no_outer_frame(self):
        intent = resolve_lookbook_layout_intent(
            "城市故事",
            {"preset_id": "grid-3x3", "gap": 0},
            "16:9",
        )
        prompt = build_lookbook_shot_prompt(
            "城市故事",
            {"palette": "red and white"},
            {"index": 1, "series_count": 1, "beat": "开场", "story_purpose": "进入美术馆", "continuity_in": "开始", "continuity_out": "继续"},
            layout_intent=intent,
        )
        self.assertIn("exactly 9 panels arranged as 3 rows x 3 columns", prompt)
        self.assertIn("Each individual panel targets a 16:9 aspect ratio", prompt)
        self.assertIn("zero internal gutters", prompt)
        self.assertIn("zero outer margin", prompt)
        self.assertIn("presentation board", prompt)
        self.assertNotIn("never draw a grid", prompt)

    def test_legacy_empty_layout_intent_falls_back_without_prompt_failure(self):
        cards = [{
            "index": 1,
            "beat": "开场",
            "story_purpose": "建立人物",
            "continuity_in": "开始",
            "continuity_out": "继续",
        }]
        prompts = main.lookbook_generation_prompts({
            "count": 1,
            "aspect_ratio": "16:9",
            "inputs": [],
            "options": {
                "prompt_policy": "lookbook",
                "lookbook_mode": "story-campaign",
                "instruction": "生成一张时装广告",
                "lookbook_layout_intent": {},
                "lookbook_shot_cards": cards,
            },
        })
        self.assertEqual(len(prompts), 1)
        self.assertIn("SINGLE-FRAME HARD STOP", prompts[0])

    def test_scene_styled_story_forbids_reference_interview_clothes(self):
        prompt = build_lookbook_shot_prompt(
            "为两个女牛仔重新设计经典蓝色牛仔套装",
            {"wardrobe": "classic blue tailored denim cowgirl suits"},
            {"index": 1, "beat": "开场", "story_purpose": "进入舞池", "continuity_in": "开始", "continuity_out": "准备solo"},
            ["人物1", "人物2", "场景"],
            wardrobe_mode="scene_styled",
        )
        self.assertIn("IDENTITY-ONLY WARDROBE OVERRIDE", prompt)
        self.assertIn("photographed clothing is interview/source clothing and is forbidden", prompt)
        self.assertNotIn("preserve the wardrobe and accessories visible", prompt)

    def test_storyboard_ai_response_must_return_exact_count(self):
        cards = [
            {
                "index": index,
                "beat": "开场" if index == 1 else "收束" if index == 2 else "发展",
                "story_purpose": f"推进第{index}个画面",
                "continuity_in": "承接上一画面",
                "continuity_out": "交给下一画面",
            }
            for index in range(1, 3)
        ]

        async def fake_canvas_llm(_request):
            return {"text": json.dumps({
                "logline": "雨夜走向书店",
                "campaign_bible": {"wardrobe": "黑色风衣", "continuity_locks": ["保持左手纸袋"]},
                "shot_cards": cards,
            }, ensure_ascii=False)}

        snapshot = {
            "operation": "universal",
            "count": 2,
            "aspect_ratio": "16:9",
            "resolution": "2k",
            "quality": "high",
            "inputs": [],
            "options": {
                "prompt_policy": "lookbook",
                "lookbook_mode": "story-campaign",
                "instruction": "生成两张连续故事图",
            },
            "prompt": "base",
        }
        with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "vision", "model": "vision-model"}), patch.object(main, "canvas_llm", new=fake_canvas_llm):
            enriched, meta = asyncio.run(main.enrich_lookbook_storyboard(snapshot))
        self.assertEqual(meta["status"], "succeeded")
        self.assertEqual(len(enriched["options"]["lookbook_shot_cards"]), 2)
        self.assertEqual(enriched["options"]["lookbook_bible"]["wardrobe"], "黑色风衣")

    def test_ai_brief_parser_chooses_settings_for_natural_language_without_fixed_keywords(self):
        async def fake_canvas_llm(_request):
            return {"text": json.dumps({
                "settings": {
                    "count": 9,
                    "aspect_ratio": "社媒竖版",
                    "resolution": "超清",
                    "quality": "高质量",
                    "delivery_type": "fashion-story",
                },
                "rationale": "需求是完整的社交媒体时装故事，需要多镜头竖版组图",
                "confidence": 0.92,
            }, ensure_ascii=False)}

        snapshot = {
            "operation": "universal",
            "count": 4,
            "aspect_ratio": "16:9",
            "resolution": "2k",
            "quality": "high",
            "mode": "standard",
            "source_dimensions": {"width": 1024, "height": 1024},
            "inputs": [],
            "options": {
                "prompt_policy": "lookbook",
                "lookbook_mode": "story-campaign",
                "instruction": "做一套适合社交媒体发布的完整时装故事大片",
            },
            "prompt": "base",
        }
        with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "vision", "model": "vision-model"}), patch.object(main, "canvas_llm", new=fake_canvas_llm):
            enriched, meta = asyncio.run(main.enrich_lookbook_brief_settings(snapshot))
        self.assertEqual(meta["status"], "succeeded")
        self.assertEqual(enriched["count"], 4)
        self.assertEqual(enriched["aspect_ratio"], "9:16")
        self.assertEqual(enriched["resolution"], "4k")
        self.assertEqual(enriched["options"]["lookbook_brief_parse"]["sources"]["count"], "node")

    def test_ai_brief_parser_cannot_override_explicit_user_parameters(self):
        async def fake_canvas_llm(_request):
            return {"text": '{"settings":{"count":8,"aspect_ratio":"9:16","resolution":"2k","quality":"medium"}}'}

        snapshot = {
            "operation": "universal", "count": 4, "aspect_ratio": "16:9", "resolution": "2k", "quality": "high",
            "mode": "standard", "source_dimensions": {"width": 1024, "height": 1024}, "inputs": [], "prompt": "base",
            "options": {"prompt_policy": "lookbook", "lookbook_mode": "story-campaign", "instruction": "生成12张16:9、4K的故事图"},
        }
        with patch.object(main, "configured_ecommerce_vision_route", return_value={"provider_id": "vision", "model": "vision-model"}), patch.object(main, "canvas_llm", new=fake_canvas_llm):
            enriched, _meta = asyncio.run(main.enrich_lookbook_brief_settings(snapshot))
        self.assertEqual(enriched["count"], 12)
        self.assertEqual(enriched["aspect_ratio"], "16:9")
        self.assertEqual(enriched["resolution"], "4k")
        self.assertEqual(enriched["options"]["lookbook_brief_parse"]["sources"]["count"], "brief")

    def test_story_generation_uses_one_request_per_shot_and_restores_order(self):
        calls = []
        progress = []

        async def fake_batch(**kwargs):
            calls.append(kwargs)
            frame = int(kwargs["prompt"].split("story frame ", 1)[1].split(";", 1)[0])
            await asyncio.sleep(0.01 * (4 - frame))
            return {
                "provider": {"id": "vision", "name": "Vision"},
                "model": "vision-model",
                "images": [f"/assets/frame-{frame}.png"],
                "image_items": [{"url": f"/assets/frame-{frame}.png"}],
                "raw": {},
                "generation_elapsed_seconds": frame * 2.5,
            }

        cards = [
            {"index": index, "beat": "发展", "story_purpose": "推进", "continuity_in": "承接", "continuity_out": "继续"}
            for index in range(1, 4)
        ]
        snapshot = {
            "count": 3,
            "size": "1920x1080",
            "quality": "high",
            "inputs": [],
            "options": {
                "prompt_policy": "lookbook",
                "lookbook_mode": "story-campaign",
                "instruction": "连续故事",
                "lookbook_bible": {"wardrobe": "黑色风衣"},
                "lookbook_shot_cards": cards,
            },
        }
        with patch.object(main, "lookbook_generation_prompts", side_effect=lambda value: [f"story frame {index};" for index in range(1, 4)]), patch.object(main, "execute_ai_image_batch", new=fake_batch):
            batch = asyncio.run(main.execute_lookbook_story_batch(snapshot, {"provider_id": "vision", "model": "vision-model"}, progress_callback=progress.append))
        self.assertEqual(len(calls), 3)
        self.assertTrue(all(call["count"] == 1 for call in calls))
        self.assertEqual(batch["images"], ["/assets/frame-1.png", "/assets/frame-2.png", "/assets/frame-3.png"])
        self.assertEqual([item["shot_index"] for item in batch["image_items"]], [1, 2, 3])
        self.assertEqual(batch["provider"]["id"], "vision")
        self.assertEqual([item["generation_elapsed_seconds"] for item in batch["image_items"]], [2.5, 5.0, 7.5])
        self.assertEqual(sorted(item["image_items"][0]["generation_elapsed_seconds"] for item in progress), [2.5, 5.0, 7.5])

    def test_story_generation_reuses_first_frame_as_continuity_anchor(self):
        calls = []

        async def fake_batch(**kwargs):
            calls.append(kwargs)
            frame = int(kwargs["prompt"].split("story frame ", 1)[1].split(";", 1)[0])
            return {
                "provider": {"id": "vision", "name": "Vision"},
                "model": "vision-model",
                "images": [f"/assets/frame-{frame}.png"],
                "image_items": [{"url": f"/assets/frame-{frame}.png"}],
                "raw": {},
            }

        cards = [
            {"index": index, "beat": "发展", "story_purpose": "推进", "continuity_in": "承接", "continuity_out": "继续"}
            for index in range(1, 4)
        ]
        snapshot = {
            "count": 3, "size": "1920x1080", "quality": "high", "inputs": [],
            "options": {"prompt_policy": "lookbook", "lookbook_mode": "story-campaign", "instruction": "连续故事", "lookbook_shot_cards": cards},
        }
        with patch.object(main, "lookbook_generation_prompts", side_effect=lambda value: [f"story frame {index};" for index in range(1, 4)]), patch.object(main, "execute_ai_image_batch", new=fake_batch):
            asyncio.run(main.execute_lookbook_story_batch(snapshot, {"provider_id": "vision", "model": "vision-model"}))
        self.assertEqual(len(calls), 3)
        self.assertFalse(any(item.get("role") == "continuity-anchor" for item in calls[0]["references"]))
        self.assertTrue(any(item.get("role") == "continuity-anchor" for item in calls[1]["references"]))
        self.assertTrue(any(item.get("role") == "continuity-anchor" for item in calls[2]["references"]))

    def test_scene_reference_zoom_tracks_mandatory_shot_scale(self):
        self.assertEqual(main.lookbook_scene_zoom_for_card({"camera": {"shot_size": "35mm environmental wide establishing shot"}}), 1.0)
        self.assertEqual(main.lookbook_scene_zoom_for_card({"camera": {"shot_size": "50mm medium-full action shot, knees-to-head"}}), 1.25)
        self.assertEqual(main.lookbook_scene_zoom_for_card({"camera": {"shot_size": "85mm tight action close-up, chest-up with hands entering frame"}}), 1.9)
        self.assertEqual(main.lookbook_scene_zoom_for_card({"camera": {"shot_size": "50mm low-angle medium hero two-shot, knees-up"}}), 1.5)

    def test_scene_reference_package_keeps_master_and_appends_derived_region(self):
        references = [
            {"url": "/assets/model.png", "reference_type": "subject", "lookbook_role": "人物"},
            {"url": "/assets/scene.png", "reference_type": "scene", "lookbook_role": "场景", "reference_id": "scene-1"},
        ]
        derived = {
            **references[1],
            "url": "/output/lookbook_scene_zoom_test.jpg",
            "lookbook_scene_derived": True,
            "lookbook_scene_source_index": 2,
        }
        card = {"camera": {"shot_size": "85mm tight action close-up, chest-up with hands entering frame"}}
        with patch.object(main, "lookbook_scene_reference_for_card", return_value=derived):
            packaged = main.lookbook_references_for_card(references, card, max_references=4)
        self.assertEqual([item["url"] for item in packaged[:2]], ["/assets/model.png", "/assets/scene.png"])
        self.assertEqual(packaged[2]["url"], "/output/lookbook_scene_zoom_test.jpg")
        self.assertIn("Image 2 is an immutable full scene master", main.lookbook_scene_reference_package_prompt(packaged))
        self.assertIn("derived region navigation crop from scene master Image 2", main.lookbook_scene_reference_package_prompt(packaged))

    def test_scene_reference_package_never_drops_master_at_provider_limit(self):
        references = [
            {"url": "/assets/model.png", "reference_type": "subject", "lookbook_role": "人物"},
            {"url": "/assets/scene.png", "reference_type": "scene", "lookbook_role": "场景"},
        ]
        card = {"camera": {"shot_size": "85mm tight action close-up, chest-up with hands entering frame"}}
        with patch.object(main, "lookbook_scene_reference_for_card") as crop:
            packaged = main.lookbook_references_for_card(references, card, max_references=2)
        crop.assert_not_called()
        self.assertEqual(packaged, references)

    def test_scene_focus_follows_shot_region_and_ground_detail(self):
        left = main.lookbook_scene_focus_for_card({"scene_region": "画面左侧门廊", "composition": "人物位于左三分"})
        right_ground = main.lookbook_scene_focus_for_card({"scene_region": "right side pavement and footwear"})
        self.assertEqual(left, (0.35, 0.48))
        self.assertEqual(right_ground, (0.65, 0.62))

    def test_reference_analysis_extracts_scene_geometry_and_extension_limits(self):
        calls = []

        async def fake_canvas_llm(payload):
            calls.append(payload)
            return {"text": '{"scene_masters":[]}'}

        snapshot = {
            "operation": "universal",
            "inputs": [{"url": "/assets/scene.png", "reference_type": "scene", "lookbook_role": "场景", "label": "海边小屋"}],
            "options": {"prompt_policy": "lookbook"},
        }
        route = {"provider_id": "vision", "model": "vision-model"}
        with patch.object(main, "configured_ecommerce_vision_route", return_value=route), patch.object(main, "canvas_llm", new=fake_canvas_llm):
            _enriched, meta = asyncio.run(main.enrich_lookbook_reference_analysis(snapshot))
        self.assertEqual(meta["status"], "succeeded")
        self.assertIn("scene_masters", calls[0].message)
        self.assertIn("门窗/开口数量与相对位置", calls[0].message)
        self.assertIn("extension_limits", calls[0].message)

    def test_scene_masters_are_prioritized_for_limited_quality_analysis(self):
        references = [
            {"url": f"/assets/person-{index}.png", "reference_type": "subject", "lookbook_role": "人物"}
            for index in range(12)
        ]
        references.append({"url": "/assets/scene.png", "reference_type": "scene", "lookbook_role": "场景"})
        selected = main.prioritize_lookbook_scene_references(references, 10)
        self.assertEqual(selected[0]["url"], "/assets/scene.png")
        self.assertEqual(len(selected), 10)

    def test_quality_gate_rejects_replacement_locations_when_scene_is_supplied(self):
        calls = []

        async def fake_canvas_llm(payload):
            calls.append(payload)
            return {"text": '{"passed":true,"score":90,"weak_indices":[],"issues":[],"corrections":{},"summary":"ok"}'}

        snapshot = {
            "inputs": [{"url": "/assets/scene.png", "reference_type": "scene", "lookbook_role": "场景", "label": "海边小屋"}],
            "options": {"prompt_policy": "lookbook", "instruction": "人物走近小屋"},
        }
        route = {"provider_id": "vision", "model": "vision-model"}
        with patch.object(main, "configured_ecommerce_vision_route", return_value=route), patch.object(main, "canvas_llm", new=fake_canvas_llm):
            result = asyncio.run(main.analyze_lookbook_outputs(snapshot, ["/output/frame.png"]))
        self.assertTrue(result["passed"])
        self.assertIn("相似风格的另一个地点", calls[0].message)
        self.assertIn("原始参考：场景", calls[0].image_labels[0])


if __name__ == "__main__":
    unittest.main()
