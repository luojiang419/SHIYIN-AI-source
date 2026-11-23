import asyncio
import subprocess
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

import main


ORIGINAL = "只更换衣服，保留原来的姿态与背景。\n不要添加文字。"
REFERENCES = [
    {"url": "/assets/person.png", "name": "人物"},
    {"url": "/assets/garment.png", "name": "服装"},
]


@pytest.fixture
def assistant(monkeypatch):
    monkeypatch.setattr(main, "configured_image_prompt_optimizer_route", lambda *args: {
        "provider_id": "assistant", "model": "chat-model",
    })
    monkeypatch.setattr(main, "resolve_chat_transport", lambda *args: {
        "protocol": "chat_completions", "model": "chat-model", "provider": {},
    })
    monkeypatch.setattr(main, "reference_to_data_url", lambda *args, **kwargs: "data:image/png;base64,abc")
    request = AsyncMock()
    monkeypatch.setattr(main, "request_llm_json", request)
    return request


def break_assistant(monkeypatch, assistant, failure):
    if failure == "missing":
        monkeypatch.setattr(main, "configured_image_prompt_optimizer_route", lambda *args: None)
    elif failure == "transport-config":
        def invalid(*args):
            raise main.HTTPException(400, "invalid assistant config")
        monkeypatch.setattr(main, "resolve_chat_transport", invalid)
    elif failure == "auth":
        assistant.side_effect = main.HTTPException(401, "invalid assistant key")
    elif failure == "timeout":
        assistant.side_effect = TimeoutError()
    else:
        assistant.return_value = {"choices": [{"message": {"content": "invalid JSON"}}]}


@pytest.mark.parametrize("failure", ["missing", "transport-config", "auth", "timeout", "invalid-output"])
def test_image_generation_submits_original_and_all_references(monkeypatch, assistant, failure):
    break_assistant(monkeypatch, assistant, failure)
    monkeypatch.setattr(main, "resolve_image_generation_selection", lambda *args: {
        "provider_id": "image", "model": "image-model",
    })
    upstream = AsyncMock(return_value={
        "provider": {"id": "image"}, "model": "image-model", "references": REFERENCES,
        "raw": {}, "images": ["/output/image.png"], "image_items": [], "count": 1,
        "generation_started_at": 1, "generation_completed_at": 2, "generation_elapsed_seconds": 1,
    })
    monkeypatch.setattr(main, "execute_ai_image_batch", upstream)
    monkeypatch.setattr(main, "save_to_history", lambda *args, **kwargs: None)
    monkeypatch.setattr(main, "GLOBAL_LOOP", None)
    result = asyncio.run(main.build_online_image_result(main.OnlineImageRequest(
        prompt=ORIGINAL, provider_id="image", model="image-model", reference_images=REFERENCES,
    )))
    upstream.assert_awaited_once()
    sent = upstream.await_args.kwargs
    assert sent["prompt"] == ORIGINAL
    assert [ref["url"] for ref in sent["references"]] == [ref["url"] for ref in REFERENCES]
    assert result["prompt_original"] == ORIGINAL
    assert result["prompt_optimization"]["status"] == "fallback"
    if failure in {"missing", "transport-config"}:
        assistant.assert_not_awaited()


@pytest.mark.parametrize("failure", ["missing", "transport-config", "auth", "timeout", "invalid-output"])
def test_independent_image_optimizer_returns_original(monkeypatch, assistant, failure):
    break_assistant(monkeypatch, assistant, failure)
    monkeypatch.setattr(main, "resolve_image_generation_selection", lambda *args: {
        "provider_id": "image", "model": "image-model",
    })
    result = asyncio.run(main.image_prompt_optimize(main.ImagePromptOptimizeRequest(
        prompt=ORIGINAL, reference_images=REFERENCES,
    )))
    assert result["prompt"] == ORIGINAL
    assert result["prompt_optimization"]["status"] == "fallback"


@pytest.mark.parametrize("failure", ["missing", "transport-config", "auth", "timeout", "invalid-output"])
def test_pose_replicate_submits_original_increment(monkeypatch, assistant, failure):
    break_assistant(monkeypatch, assistant, failure)
    upstream = AsyncMock(return_value={"task_id": "canvas_img_fallback", "status": "queued"})
    monkeypatch.setattr(main, "create_canvas_image_task", upstream)
    monkeypatch.setattr(main, "resolve_image_generation_selection", lambda *args: {
        "provider_id": "image", "model": "image-model",
    })
    payload = main.PoseReplicateTaskRequest(
        mode="skeleton", user_instruction=ORIGINAL,
        inputs={
            "pose_reference": {"url": "/assets/person.png"},
            "control_map": {"url": "/assets/skeleton.png"},
            "target_image": {"url": "/assets/garment.png"},
        },
        generation={"provider_id": "image", "model": "image-model", "aspect_ratio": "16:9"},
    )
    result = asyncio.run(main.create_pose_replicate_task(payload))
    upstream.assert_awaited_once()
    sent = upstream.await_args.args[0]
    assert ORIGINAL in sent.prompt
    assert sent.auto_optimize_prompt is False
    assert [ref.url for ref in sent.reference_images] == ["/assets/person.png", "/assets/skeleton.png", "/assets/garment.png"]
    assert result["pose_replicate"]["prompt_source"] == "original-merged"
    assert result["pose_replicate"]["assistant_calls"] == int(failure not in {"missing", "transport-config"})


def test_empty_successful_image_optimization_uses_original(monkeypatch):
    monkeypatch.setattr(main, "optimize_image_prompt", AsyncMock(return_value={
        "prompt": "  ", "metadata": {"status": "optimized"},
    }))
    result = asyncio.run(main.prepare_image_generation_prompt(
        main.OnlineImageRequest(prompt=ORIGINAL), {"provider_id": "image", "model": "image-model"},
    ))
    assert result["prompt"] == ORIGINAL
    assert result["metadata"]["status"] == "fallback"


def test_image_cancellation_is_not_swallowed(monkeypatch):
    monkeypatch.setattr(main, "optimize_image_prompt", AsyncMock(side_effect=asyncio.CancelledError()))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(main.prepare_image_generation_prompt(
            main.OnlineImageRequest(prompt=ORIGINAL), {"provider_id": "image", "model": "image-model"},
        ))


def test_modelscope_frontend_uses_original_on_optimizer_failures():
    root = Path(__file__).resolve().parent.parent
    script = r'''
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const source = fs.readFileSync('static/js/smart-canvas.js', 'utf8');
const start = source.indexOf('async function optimizeSmartModelscopePrompt(');
const end = source.indexOf('\nasync function urlToBase64', start);
const context = {SMART_REFERENCE_IMAGE_MAX: 12};
vm.createContext(context);
vm.runInContext(source.slice(start, end), context);
(async () => {
  for (const response of [
    {ok: false},
    {ok: true, json: async () => {throw new Error('invalid JSON');}},
    {ok: true, json: async () => ({prompt: ''})},
    {ok: true, json: async () => ({prompt: 'original', prompt_optimization: {status:'fallback'}})},
  ]) {
    context.fetch = async () => response;
    assert.equal(await context.optimizeSmartModelscopePrompt('original', [], {}, ''), 'original');
  }
  context.fetch = async () => {throw new Error('offline');};
  assert.equal(await context.optimizeSmartModelscopePrompt('original', [], {}, ''), 'original');
  context.fetch = async () => ({ok:true, json:async () => ({prompt:'optimized'})});
  assert.equal(await context.optimizeSmartModelscopePrompt('original', [], {}, ''), 'optimized');
})().catch(error => {console.error(error); process.exitCode = 1;});
'''
    subprocess.run(["node", "-e", script], cwd=root, check=True, capture_output=True, text=True)
