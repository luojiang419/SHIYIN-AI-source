import asyncio
import json
from unittest.mock import AsyncMock

import httpx
import pytest
from pydantic import Field, create_model

import main


@pytest.fixture
def routes(monkeypatch):
    providers = [
        {"id": "primary", "name": "首选", "enabled": True, "chat_models": ["primary-model"], "protocol": "openai", "base_url": "https://primary.test"},
        {"id": "backup", "name": "备用", "enabled": True, "chat_models": ["backup-model"], "protocol": "openai", "base_url": "https://backup.test"},
    ]
    monkeypatch.setattr(main, "load_api_providers", lambda: providers)
    monkeypatch.setattr(main, "api_headers", lambda **kw: {"Authorization": "Bearer secret-not-for-ui"})
    monkeypatch.setattr(main, "api_card_removal_ids", lambda: [])
    return providers


def reply(text="备用成功"):
    return {"choices": [{"message": {"content": text}}]}


def test_film_set_live_progress_reaches_callback_before_request_finishes(monkeypatch, routes):
    observed = []

    def publish(delta):
        observed.append(delta)

    publish.live = True

    async def request(transport, messages, retry_524=0, on_text_delta=None):
        assert "_assistant_candidates" not in transport
        assert transport["model"] == "primary-model"
        await on_text_delta("正在读取选中角色")
        assert observed == ["正在读取选中角色"], "不能等整轮完成才转发公开进度"
        return reply("已完成检查")

    monkeypatch.setattr(main, "_request_llm_json_once", request)
    result = asyncio.run(main.canvas_llm(main.CanvasLLMRequest(
        message="检查片场", provider="primary", model="primary-model", retry_524=0,
    ), progress_callback=publish))
    assert result["text"] == "已完成检查"
    assert result["timing"]["streamed_text_observed"]


def test_film_set_codex_transport_preserves_scoped_large_message_schema(monkeypatch):
    model = create_model("LargeFilmSetRequest", __base__=main.CanvasLLMRequest,
                         message=(str, Field(min_length=1, max_length=2000000)))
    monkeypatch.setattr(main, "resolve_chat_transport", lambda *args: {
        "provider": {"id": "codex"}, "protocol": "codex", "model": "codex-model",
        "_assistant_candidates": [], "_assistant_attempts": [],
    })

    async def codex(payload, history):
        assert len(payload.message) == 90000
        return "已收到完整场景上下文", {}

    monkeypatch.setattr(main, "codex_chat_text", codex)

    def progress(delta):
        pass

    progress.live = progress.large_context = True
    result = asyncio.run(main.canvas_llm(model(message="景" * 90000, model="codex-model"), progress_callback=progress))
    assert result["text"] == "已收到完整场景上下文"


def test_primary_success_does_not_call_backup(monkeypatch, routes):
    request = AsyncMock(return_value=reply("首选成功"))
    monkeypatch.setattr(main, "_request_llm_json_once", request)
    transport = main.resolve_chat_transport("primary", "primary-model", "")
    result = asyncio.run(main.request_llm_json(transport, [{"role": "user", "content": "hello"}]))
    assert main.text_from_llm_response(result) == "首选成功"
    request.assert_awaited_once()
    assert not transport["assistant_route"]["fallback_used"]


@pytest.mark.parametrize("failure", ["auth", "quota", "limit", "server", "timeout", "empty", "invalid-json"])
def test_actual_http_request_fails_over_and_preserves_messages(monkeypatch, routes, failure):
    requests = []
    messages = [{"role": "system", "content": "保留约束"}, {"role": "user", "content": [
        {"type": "text", "text": "保留原始需求"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,YWJj"}},
    ]}]

    def handle(request):
        requests.append((request.url.host, json.loads(request.content)))
        if request.url.host == "primary.test":
            if failure == "timeout":
                raise httpx.ReadTimeout("timeout", request=request)
            if failure == "empty":
                return httpx.Response(200, json=reply(""))
            if failure == "invalid-json":
                return httpx.Response(200, text="invalid JSON")
            return httpx.Response({"auth": 401, "quota": 402, "limit": 429, "server": 503}[failure], text="secret-not-for-ui")
        return httpx.Response(200, json=reply())

    client = httpx.AsyncClient
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    transport = main.resolve_chat_transport("primary", "primary-model", "")
    result = asyncio.run(main.request_llm_json(transport, messages, retry_524=0))
    assert main.text_from_llm_response(result) == "备用成功"
    assert [host for host, _ in requests] == ["primary.test", "backup.test"]
    assert all(body["messages"] == messages for _, body in requests)
    assert transport["model"] == "backup-model"
    assert transport["assistant_route"]["provider_id"] == "backup"
    assert transport["assistant_route"]["fallback_used"]
    assert "secret-not-for-ui" not in json.dumps(transport["assistant_route"])


@pytest.mark.parametrize("missing", ["deleted", "disabled", "missing-models", "missing-key"])
def test_invalid_selected_configuration_uses_backup(monkeypatch, routes, missing):
    if missing == "deleted":
        routes.pop(0)
    elif missing == "disabled":
        routes[0]["enabled"] = False
    elif missing == "missing-models":
        routes[0]["chat_models"] = []
    else:
        def headers(**kwargs):
            if kwargs["provider"]["id"] == "primary":
                raise main.HTTPException(400, "missing key")
            return {}
        monkeypatch.setattr(main, "api_headers", headers)
    transport = main.resolve_chat_transport("primary", "primary-model", "")
    assert transport["provider"]["id"] == "backup"
    assert transport["model"] == "backup-model"


def test_all_failed_returns_actionable_redacted_error(monkeypatch, routes):
    monkeypatch.setattr(main, "_request_llm_json_once", AsyncMock(side_effect=main.HTTPException(401, "secret-not-for-ui")))
    transport = main.resolve_chat_transport("primary", "primary-model", "")
    with pytest.raises(main.HTTPException) as caught:
        asyncio.run(main.request_llm_json(transport, [], retry_524=0))
    assert caught.value.status_code == 503
    assert caught.value.detail["code"] == "assistant_unavailable"
    assert [item["provider_id"] for item in caught.value.detail["attempts"]] == ["primary", "backup"]
    assert "secret-not-for-ui" not in json.dumps(caught.value.detail)


def test_no_configuration_prompts_setup(monkeypatch):
    monkeypatch.setattr(main, "load_api_providers", lambda: [])
    with pytest.raises(main.HTTPException) as caught:
        main.resolve_chat_transport("removed", "model", "")
    assert caught.value.detail["code"] == "assistant_unavailable"


@pytest.mark.parametrize("failure", [asyncio.CancelledError(), main.HTTPException(422, "invalid reference")])
def test_cancellation_and_local_validation_do_not_try_backup(monkeypatch, routes, failure):
    request = AsyncMock(side_effect=failure)
    monkeypatch.setattr(main, "_request_llm_json_once", request)
    with pytest.raises(type(failure)):
        asyncio.run(main.request_llm_json(main.resolve_chat_transport("primary", "primary-model", ""), []))
    request.assert_awaited_once()


def test_cross_protocol_fallback_returns_actual_model_and_discards_partial_text(monkeypatch, routes):
    routes[1]["request_protocol"] = "responses"
    observed = []

    async def request(transport, messages, **kwargs):
        await kwargs["on_text_delta"]("失败草稿" if transport["model"] == "primary-model" else "成功正文")
        if transport["model"] == "primary-model":
            raise main.HTTPException(502, "broken stream")
        return {"output_text": "成功正文"}

    monkeypatch.setattr(main, "_request_llm_json_once", request)
    result = asyncio.run(main.canvas_llm(main.CanvasLLMRequest(
        message="hello", provider="primary", model="primary-model", retry_524=0,
    ), progress_callback=observed.append))
    assert result["text"] == "成功正文"
    assert result["model"] == "backup-model"
    assert result["assistant_route"]["provider_id"] == "backup"
    assert observed == ["成功正文"]


def test_codex_backup_uses_cli_without_http_and_keeps_images(monkeypatch, routes):
    routes[1]["protocol"] = "codex"
    monkeypatch.setattr(main, "_request_llm_json_once", AsyncMock(side_effect=main.HTTPException(401, "invalid key")))
    codex = AsyncMock(return_value=("CLI回复", {}))
    monkeypatch.setattr(main, "codex_chat_text", codex)
    transport = main.resolve_chat_transport("primary", "primary-model", "")
    messages = [{"role": "user", "content": [{"type": "text", "text": "分析图片"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,YWJj"}}]}]
    assert main.text_from_llm_response(asyncio.run(main.request_llm_json(transport, messages))) == "CLI回复"
    assert codex.await_args.args[0].images == ["data:image/png;base64,YWJj"]
