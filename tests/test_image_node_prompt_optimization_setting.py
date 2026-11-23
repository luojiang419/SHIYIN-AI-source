import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

import main
from canvas_core.app_config import read_app_config, update_app_settings


def request(kind="generator", **kwargs):
    return main.OnlineImageRequest(prompt="保持人物原貌和姿态", provider_id="custom", model="image-model",
                                   prompt_context={"node_type":kind}, **kwargs)


def test_setting_is_off_for_new_and_legacy_config_and_persists_without_losing_fields(tmp_path):
    assert read_app_config(tmp_path)["image_node_prompt_optimization"] is False
    path = tmp_path / "config" / "app.json"
    path.parent.mkdir()
    path.write_text(json.dumps({"host":"127.0.0.1", "custom_field":{"keep":True}}), encoding="utf-8")
    assert read_app_config(tmp_path)["image_node_prompt_optimization"] is False
    for enabled in (True, False):
        saved = update_app_settings(tmp_path, image_node_prompt_optimization=enabled)
        assert read_app_config(tmp_path)["image_node_prompt_optimization"] is enabled
        assert saved["host"] == "127.0.0.1" and saved["custom_field"] == {"keep":True}
    before = path.read_bytes()
    with pytest.raises(ValueError, match="布尔值"):
        update_app_settings(tmp_path, image_node_prompt_optimization="false")
    assert path.read_bytes() == before


@pytest.mark.parametrize("enabled", [False, True])
def test_only_normal_generator_follows_setting_and_calls_optimizer_when_enabled(enabled):
    payload = request()
    optimizer = AsyncMock(return_value={"prompt":"优化后的提示词", "original_prompt":payload.prompt, "metadata":{"status":"optimized"}})
    with patch.object(main, "read_app_config", return_value={"image_node_prompt_optimization":enabled}), patch.object(main, "optimize_image_prompt", optimizer):
        snapshot = main.online_image_request_snapshot(payload)
        result = asyncio.run(main.prepare_image_generation_prompt(payload, {"provider_id":"custom", "model":"image-model"}))
    assert snapshot["auto_optimize_prompt"] is enabled
    assert optimizer.await_count == int(enabled)
    assert result["prompt"] == ("优化后的提示词" if enabled else payload.prompt)
    assert result["metadata"]["status"] == ("optimized" if enabled else "disabled")


@pytest.mark.parametrize("kind,optimize", [("lookbook",True), ("batchGenerator",True), ("multi-view",True),
                                         ("film-line-art",True), ("film-storyboard",False), ("pose-replicate",False), ("",True)])
def test_special_nodes_keep_their_existing_behavior_without_reading_toggle(kind, optimize):
    payload = request(kind, auto_optimize_prompt=optimize)
    optimizer = AsyncMock(return_value={"prompt":"专用节点优化", "metadata":{"status":"optimized"}})
    with patch.object(main, "read_app_config", side_effect=AssertionError("专用节点不应读取普通图片开关")), patch.object(main, "optimize_image_prompt", optimizer):
        result = asyncio.run(main.prepare_image_generation_prompt(payload, {"provider_id":"custom", "model":"image-model"}))
    assert optimizer.await_count == int(optimize)
    assert result["prompt"] == ("专用节点优化" if optimize else payload.prompt)


def test_accepted_task_freezes_effective_state_but_next_request_uses_latest_setting():
    config = {"image_node_prompt_optimization":False}
    payload = request()
    with patch.object(main, "read_app_config", return_value=config):
        assert main.online_image_request_snapshot(payload)["auto_optimize_prompt"] is False
        config["image_node_prompt_optimization"] = True
        assert main.image_prompt_optimization_enabled(payload) is False
        assert main.image_prompt_optimization_enabled(request()) is True
        assert main.image_prompt_optimization_enabled(request(auto_optimize_prompt=False)) is False


def test_setting_off_passes_original_prompt_to_image_adapter_without_assistant():
    payload = request()
    captured = {}
    async def execute(**kwargs):
        captured.update(kwargs)
        return {"provider":{"id":"custom"}, "model":"image-model", "references":[], "count":1,
                "raw":{}, "images":["/output/test.png"], "image_items":[], "generation_started_at":1,
                "generation_completed_at":2, "generation_elapsed_seconds":1}
    with patch.object(main, "read_app_config", return_value={}), patch.object(main, "optimize_image_prompt", AsyncMock()) as optimizer, patch.object(
        main, "resolve_image_generation_selection", return_value={"provider_id":"custom", "model":"image-model"}
    ), patch.object(main, "execute_ai_image_batch", side_effect=execute), patch.object(main, "save_to_history"), patch.object(main, "GLOBAL_LOOP", None):
        result = asyncio.run(main.build_online_image_result(payload))
    assert captured["prompt"] == payload.prompt
    assert result["prompt_original"] == payload.prompt
    assert result["prompt_optimization"]["status"] == "disabled"
    optimizer.assert_not_awaited()
