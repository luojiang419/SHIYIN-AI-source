import asyncio
import json
import ssl
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch


ROOT = Path(__file__).resolve().parent.parent


class FakeResponse:
    def __init__(self, status_code, payload=None, text=None, headers=None, stream_lines=None):
        self.status_code = status_code
        self._payload = payload
        self.text = text if text is not None else (json.dumps(payload, ensure_ascii=False) if payload is not None else "")
        self._stream_lines = list(stream_lines or [])
        self.headers = dict(headers or {})
        if self._stream_lines:
            self.headers.setdefault("content-type", "text/event-stream")
        self.content = self.text.encode("utf-8")
        self.request = None

    def json(self):
        if self._payload is None:
            raise ValueError("not json")
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise AssertionError(f"unexpected HTTP {self.status_code}")

    async def aread(self):
        return self.content

    def aiter_lines(self):
        async def iterator():
            for line in self._stream_lines:
                yield line
        return iterator()


class FakeStreamContext:
    def __init__(self, response):
        self.response = response

    async def __aenter__(self):
        return self.response

    async def __aexit__(self, exc_type, exc, tb):
        return False


class TLSFailingResponse(FakeResponse):
    def __init__(self, error):
        super().__init__(200, headers={"content-type": "text/event-stream"})
        self.error = error

    def aiter_lines(self):
        async def iterator():
            yield 'data: {"type":"response.created","response":{"status":"in_progress"}}'
            raise self.error
        return iterator()


class FakeAsyncClient:
    def __init__(self, *, get_responses=None, post_responses=None):
        self.get_responses = list(get_responses or [])
        self.post_responses = list(post_responses or [])
        self.requests = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, **kwargs):
        self.requests.append(("GET", url, kwargs))
        return self.get_responses.pop(0)

    async def post(self, url, **kwargs):
        self.requests.append(("POST", url, kwargs))
        return self.post_responses.pop(0)

    def stream(self, method, url, **kwargs):
        self.requests.append((method, url, kwargs))
        return FakeStreamContext(self.post_responses.pop(0))


class ResponsesProtocolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main

        cls.main = main
        cls.api_html = (ROOT / "static" / "api-settings.html").read_text(encoding="utf-8")
        cls.api_js = (ROOT / "static" / "js" / "api-settings.js").read_text(encoding="utf-8")
        cls.api_i18n = (ROOT / "static" / "js" / "i18n" / "api-settings.js").read_text(encoding="utf-8")

    def test_responses_protocol_is_exposed_and_persisted(self):
        self.assertIn('value="responses"', self.api_html)
        self.assertIn("Responses（原生）", self.api_html)
        self.assertIn('"api.protocolResponses"', self.api_i18n)
        self.assertIn("'openai', 'responses', 'apimart'", self.api_js)
        self.assertIn("item.request_protocol = item.protocol === 'responses' ? 'responses' : 'chat_completions'", self.api_js)
        self.assertIn("request_protocol:item.request_protocol", self.api_js)
        self.assertIn("responses", self.main.SUPPORTED_PROVIDER_PROTOCOLS)

    def test_responses_url_normalization(self):
        self.assertEqual(self.main.responses_api_url("https://example.test"), "https://example.test/v1/responses")
        self.assertEqual(self.main.responses_api_url("https://example.test/v1/"), "https://example.test/v1/responses")

    def test_probe_accepts_validation_error_as_reachable_endpoint(self):
        client = FakeAsyncClient(post_responses=[FakeResponse(400, {"error": {"message": "model is required"}})])

        ok, result = asyncio.run(self.main.probe_responses_endpoint(client, "https://example.test", "test-key"))

        self.assertTrue(ok)
        self.assertEqual(result["status"], 400)
        method, url, kwargs = client.requests[0]
        self.assertEqual((method, url), ("POST", "https://example.test/v1/responses"))
        self.assertEqual(kwargs["json"], {})
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer test-key")

    def test_address_validation_supports_missing_models_endpoint(self):
        client = FakeAsyncClient(
            get_responses=[FakeResponse(404, {"error": "not found"})],
            post_responses=[FakeResponse(400, {"error": {"message": "api relay request failed"}})],
        )
        payload = self.main.TestConnectionPayload(
            base_url="https://example.test",
            api_key="test-key",
            protocol="responses",
        )

        with patch.object(self.main.httpx, "AsyncClient", return_value=client):
            result = asyncio.run(self.main.test_provider_connection(payload))

        self.assertTrue(result["ok"])
        self.assertEqual(result["protocol"], "responses")
        self.assertTrue(result["manual_model_required"])
        self.assertEqual(result["model_count"], 0)

    def test_model_fetch_returns_manual_mode_when_models_endpoint_is_missing(self):
        client = FakeAsyncClient(
            get_responses=[FakeResponse(404, {"error": "not found"})],
            post_responses=[FakeResponse(422, {"detail": "model is required"})],
        )

        with patch.object(self.main.httpx, "AsyncClient", return_value=client):
            result = asyncio.run(self.main.fetch_models_from_upstream(
                "https://example.test", "test-key", "responses"
            ))

        self.assertEqual(result["protocol"], "responses")
        self.assertEqual(result["total"], 0)
        self.assertTrue(result["manual_model_required"])

    def test_model_fetch_uses_standard_models_endpoint_when_available(self):
        client = FakeAsyncClient(get_responses=[FakeResponse(200, {"data": [{"id": "gpt-5.6-sol"}]})])

        with patch.object(self.main.httpx, "AsyncClient", return_value=client):
            result = asyncio.run(self.main.fetch_models_from_upstream(
                "https://example.test/v1", "test-key", "responses"
            ))

        self.assertEqual(result["protocol"], "responses")
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["chat_models"], ["gpt-5.6-sol"])
        self.assertFalse(result["manual_model_required"])

    def test_unified_request_body_converts_responses_visual_input(self):
        body = self.main.build_llm_request_body(
            {"model": "gpt-5.6-sol", "protocol": "responses", "provider": {}},
            [
                {"role": "system", "content": "system rule"},
                {"role": "assistant", "content": "previous answer"},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "describe"},
                        {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
                    ],
                },
            ],
        )

        self.assertEqual(body["model"], "gpt-5.6-sol")
        self.assertEqual(body["instructions"], "system rule")
        self.assertEqual(
            body["input"][0],
            {"role": "assistant", "content": [{"type": "output_text", "text": "previous answer"}]},
        )
        self.assertEqual(body["input"][1]["content"][0], {"type": "input_text", "text": "describe"})
        self.assertEqual(
            body["input"][1]["content"][1],
            {"type": "input_image", "image_url": "data:image/png;base64,AAAA"},
        )

    def test_manual_reference_history_keeps_assistant_output_type(self):
        body = self.main.build_llm_request_body(
            {"model": "gpt-5.6-sol", "protocol": "responses", "provider": {}},
            [
                {"role": "system", "content": "只返回编辑结果"},
                {"role": "assistant", "content": "上一轮图片已生成"},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "把这张图改成夜景"},
                        {"type": "image_url", "image_url": {"url": "data:image/png;base64,EDIT"}},
                    ],
                },
            ],
        )

        self.assertEqual(body["input"][0]["content"], [{"type": "output_text", "text": "上一轮图片已生成"}])
        self.assertEqual(body["input"][1]["content"][0], {"type": "input_text", "text": "把这张图改成夜景"})
        self.assertEqual(body["input"][1]["content"][1], {"type": "input_image", "image_url": "data:image/png;base64,EDIT"})

    def test_responses_rejects_raw_video_input(self):
        with self.assertRaises(self.main.HTTPException) as raised:
            self.main.build_llm_request_body(
                {"model": "gpt-5.6-sol", "protocol": "responses", "provider": {}},
                [{"role": "user", "content": [{"type": "video_url", "video_url": {"url": "https://example.test/a.mp4"}}]}],
            )

        self.assertEqual(raised.exception.status_code, 400)
        self.assertIn("关键帧", raised.exception.detail)

    def test_responses_can_attach_builtin_web_search_tool(self):
        body = self.main.build_llm_request_body(
            {"model": "gpt-5.6-sol", "protocol": "responses", "provider": {}, "web_search": True},
            [{"role": "user", "content": "检索优秀视频分镜案例并总结方法"}],
        )
        self.assertEqual(body["tools"], [{"type": "web_search"}])

    def test_responses_web_search_can_request_sources_and_image_results(self):
        body = self.main.build_llm_request_body(
            {
                "model": "gpt-5.6-sol",
                "protocol": "responses",
                "provider": {},
                "web_search": True,
                "web_search_options": {
                    "search_context_size": "high",
                    "search_content_types": ["image", "text", "image"],
                    "image_max_results": 6,
                    "include_sources": True,
                },
            },
            [{"role": "user", "content": "研究时尚广告案例"}],
        )

        self.assertEqual(body["tools"], [{
            "type": "web_search",
            "search_context_size": "high",
            "search_content_types": ["image", "text"],
            "image_settings": {"max_results": 6, "caption": True},
        }])
        self.assertEqual(body["include"], ["web_search_call.action.sources", "web_search_call.results"])

    def test_responses_web_search_evidence_extracts_queries_sources_and_images(self):
        evidence = self.main.responses_web_search_evidence({
            "output": [
                {
                    "type": "web_search_call",
                    "action": {
                        "type": "search",
                        "queries": ["Vogue daylight editorial"],
                        "sources": [{"url": "https://vogue.example/case", "title": "Vogue case"}],
                    },
                    "results": [{
                        "type": "image_result",
                        "image_url": "https://cdn.example/case.jpg",
                        "thumbnail_url": "https://cdn.example/case-thumb.jpg",
                        "source_website_url": "https://vogue.example/case",
                        "caption": "Daylight fashion editorial",
                    }],
                },
                {
                    "type": "message",
                    "content": [{
                        "type": "output_text",
                        "text": "研究结果",
                        "annotations": [{"type": "url_citation", "url": "https://vogue.example/case", "title": "Vogue case"}],
                    }],
                },
            ],
        })

        self.assertTrue(evidence["used"])
        self.assertEqual(evidence["queries"], ["Vogue daylight editorial"])
        self.assertEqual(evidence["sources"][0]["type"], "citation")
        self.assertEqual(evidence["images"][0]["image_url"], "https://cdn.example/case.jpg")

    def test_ecommerce_native_responses_allows_builtin_web_search_for_text_requests(self):
        self.assertTrue(self.main.provider_supports_builtin_web_search({
            "id": "ecommerce-vision",
            "protocol": "responses",
            "base_url": "https://xsy-proxy.shiyingai.com/v1",
        }))
        self.assertTrue(self.main.provider_supports_builtin_web_search({
            "id": "another-responses-provider",
            "base_url": "https://relay.test/v1",
        }))

    def test_resolve_chat_transport_uses_configured_responses_endpoint(self):
        provider = {
            "id": "responses-provider",
            "protocol": "openai",
            "request_protocol": "responses",
            "responses_endpoint": "/v1/responses",
            "base_url": "https://relay.test/v1",
            "chat_models": ["gpt-5.6-sol"],
        }
        with (
            patch.object(self.main, "get_api_provider", return_value=provider),
            patch.object(self.main, "resolve_chat_provider", return_value=(
                "https://relay.test/v1",
                {"Authorization": "Bearer test-key"},
                "gpt-5.6-sol",
            )),
        ):
            transport = self.main.resolve_chat_transport("responses-provider", "gpt-5.6-sol", "")

        self.assertEqual(transport["protocol"], "responses")
        self.assertEqual(transport["url"], "https://relay.test/v1/responses")

    def test_responses_text_parser_supports_standard_output(self):
        raw = {
            "output": [
                {"type": "message", "content": [{"type": "output_text", "text": "视觉识别结果"}]}
            ]
        }

        self.assertEqual(self.main.text_from_responses_response(raw), "视觉识别结果")
        self.assertEqual(self.main.text_from_responses_response({"output_text": "直接结果"}), "直接结果")
        self.assertEqual(
            self.main.text_from_responses_response({"code": 200, "data": {"output_text": "代理包装结果"}}),
            "代理包装结果",
        )

    def test_canvas_ai_assistant_posts_responses_visual_payload(self):
        client = FakeAsyncClient(
            post_responses=[FakeResponse(200, {
                "id": "resp_test",
                "output": [{"type": "message", "content": [{"type": "output_text", "text": "一只猫"}]}],
            })]
        )
        payload = self.main.CanvasLLMRequest(
            message="图中是什么？",
            model="gpt-5.6-sol",
            provider="responses-provider",
            system_prompt="简短回答",
            messages=[{"role": "assistant", "content": "上一轮回答"}],
            images=["https://example.test/cat.png"],
        )
        provider = {
            "id": "responses-provider",
            "name": "Responses Provider",
            "protocol": "responses",
            "base_url": "https://relay.test",
            "chat_models": ["gpt-5.6-sol"],
        }

        with (
            patch.object(self.main.httpx, "AsyncClient", return_value=client),
            patch.object(self.main, "resolve_chat_provider", return_value=(
                "https://relay.test/v1",
                {"Authorization": "Bearer test-key", "Content-Type": "application/json"},
                "gpt-5.6-sol",
            )),
            patch.object(self.main, "get_api_provider", return_value=provider),
        ):
            result = asyncio.run(self.main.canvas_llm(payload))

        self.assertEqual(result["text"], "一只猫")
        method, url, kwargs = client.requests[0]
        self.assertEqual((method, url), ("POST", "https://relay.test/v1/responses"))
        self.assertEqual(kwargs["json"]["instructions"], "简短回答")
        user_message = kwargs["json"]["input"][-1]
        self.assertEqual(user_message["content"][0], {"type": "input_text", "text": "图中是什么？"})
        self.assertEqual(
            user_message["content"][1],
            {"type": "input_image", "image_url": "https://example.test/cat.png"},
        )

    def test_responses_sse_is_aggregated_into_standard_response(self):
        client = FakeAsyncClient(post_responses=[FakeResponse(
            200,
            stream_lines=[
                "event: response.created",
                'data: {"type":"response.created","response":{"id":"resp_stream","status":"in_progress"}}',
                'data: {"type":"response.output_text.delta","delta":"第一段"}',
                'data: {"type":"response.output_text.delta","delta":"第二段"}',
                'data: {"type":"response.completed","response":{"id":"resp_stream","status":"completed","usage":{"total_tokens":7}}}',
            ],
        )])
        transport = {
            "provider": {"id": "responses-provider"},
            "protocol": "responses",
            "url": "https://relay.test/v1/responses",
            "headers": {"Authorization": "Bearer test-key"},
            "model": "gpt-5.6-sol",
        }

        deltas = []
        with patch.object(self.main.httpx, "AsyncClient", return_value=client):
            result = asyncio.run(self.main.request_llm_json(
                transport,
                [{"role": "user", "content": "继续执行"}],
                retry_524=0,
                on_text_delta=deltas.append,
            ))

        self.assertEqual(result["id"], "resp_stream")
        self.assertEqual(result["output_text"], "第一段第二段")
        self.assertEqual(result["usage"]["total_tokens"], 7)
        self.assertEqual(deltas, ["第一段", "第二段"])
        self.assertEqual(client.requests[0][2]["json"]["stream"], True)

    def test_responses_sse_accepts_nested_content_part_and_output_item_events(self):
        content_part_client = FakeAsyncClient(post_responses=[FakeResponse(
            200,
            stream_lines=[
                'data: {"data":{"type":"response.content_part.done","part":{"type":"output_text","text":"内容段结果"}}}',
                "data: [DONE]",
            ],
        )])
        output_item_client = FakeAsyncClient(post_responses=[FakeResponse(
            200,
            stream_lines=[
                'data: {"type":"response.output_item.done","item":{"type":"message","content":[{"type":"output_text","text":"输出项结果"}]}}',
                "data: [DONE]",
            ],
        )])
        transport = {
            "provider": {"id": "responses-provider"},
            "protocol": "responses",
            "url": "https://relay.test/v1/responses",
            "headers": {},
            "model": "gpt-5.6-sol",
        }

        first = asyncio.run(self.main.request_responses_stream_json(content_part_client, transport, {"stream": True}))
        second = asyncio.run(self.main.request_responses_stream_json(output_item_client, transport, {"stream": True}))

        self.assertEqual(first["output_text"], "内容段结果")
        self.assertEqual(second["output_text"], "输出项结果")

    def test_responses_sse_accepts_chat_compatible_delta(self):
        client = FakeAsyncClient(post_responses=[FakeResponse(
            200,
            stream_lines=[
                'data: {"choices":[{"delta":{"content":"兼容网关文本"}}]}',
                "data: [DONE]",
            ],
        )])
        transport = {
            "provider": {"id": "responses-provider"},
            "protocol": "responses",
            "url": "https://relay.test/v1/responses",
            "headers": {},
            "model": "gpt-5.6-sol",
        }

        result = asyncio.run(self.main.request_responses_stream_json(client, transport, {"stream": True}))

        self.assertEqual(result["output_text"], "兼容网关文本")

    def test_responses_empty_stream_retries_and_recovers(self):
        client = FakeAsyncClient(post_responses=[
            FakeResponse(200, stream_lines=[
                'data: {"type":"response.created","response":{"id":"empty","status":"in_progress"}}',
                'data: {"type":"response.completed","response":{"id":"empty","status":"completed"}}',
            ]),
            FakeResponse(200, stream_lines=[
                'data: {"type":"response.output_text.delta","delta":"重试成功"}',
                'data: {"type":"response.completed","response":{"id":"ok","status":"completed"}}',
            ]),
        ])
        transport = {
            "provider": {"id": "responses-provider"},
            "protocol": "responses",
            "url": "https://relay.test/v1/responses",
            "headers": {},
            "model": "gpt-5.6-sol",
        }

        with (
            patch.object(self.main.httpx, "AsyncClient", return_value=client),
            patch.object(self.main.asyncio, "sleep", return_value=None),
        ):
            result = asyncio.run(self.main.request_llm_json(
                transport,
                [{"role": "user", "content": "分析图片"}],
                retry_524=1,
            ))

        self.assertEqual(result["output_text"], "重试成功")
        self.assertEqual(len(client.requests), 2)

    def test_responses_empty_stream_reports_attempt_count_after_retries(self):
        client = FakeAsyncClient(post_responses=[
            FakeResponse(200, stream_lines=['data: {"type":"response.completed","response":{"status":"completed"}}']),
            FakeResponse(200, stream_lines=['data: {"type":"response.completed","response":{"status":"completed"}}']),
        ])
        transport = {
            "provider": {"id": "responses-provider"},
            "protocol": "responses",
            "url": "https://relay.test/v1/responses",
            "headers": {},
            "model": "gpt-5.6-sol",
        }

        with (
            patch.object(self.main.httpx, "AsyncClient", return_value=client),
            patch.object(self.main.asyncio, "sleep", return_value=None),
        ):
            with self.assertRaises(self.main.HTTPException) as raised:
                asyncio.run(self.main.request_llm_json(
                    transport,
                    [{"role": "user", "content": "分析图片"}],
                    retry_524=1,
                ))

        self.assertEqual(raised.exception.status_code, 502)
        self.assertIn("连续 2 次", str(raised.exception.detail))
        self.assertIn("已自动重试 1 次", str(raised.exception.detail))

    def test_raw_tls_stream_failure_retries_with_a_new_client(self):
        failed = FakeAsyncClient(post_responses=[TLSFailingResponse(
            ssl.SSLError(1, "[SSL: DECRYPTION_FAILED_OR_BAD_RECORD_MAC] bad record mac"),
        )])
        recovered = FakeAsyncClient(post_responses=[FakeResponse(200, stream_lines=[
            'data: {"type":"response.output_text.delta","delta":"解析已恢复"}',
            'data: {"type":"response.completed","response":{"status":"completed"}}',
        ])])
        transport = {"provider": {"id": "ecommerce-vision"}, "protocol": "responses",
                     "url": "https://relay.test/v1/responses", "headers": {}, "model": "vision"}
        with patch.object(self.main.httpx, "AsyncClient", side_effect=[failed, recovered]) as factory, \
             patch.object(self.main.asyncio, "sleep", new_callable=AsyncMock), \
             patch.object(self.main, "log_net_error") as log:
            result = asyncio.run(self.main.request_llm_json(
                transport, [{"role": "user", "content": "分析图片"}], retry_524=1,
            ))
        self.assertEqual(result["output_text"], "解析已恢复")
        self.assertEqual(factory.call_count, 2)
        self.assertEqual(len(failed.requests), 1)
        self.assertEqual(len(recovered.requests), 1)
        self.assertEqual(log.call_args.kwargs["url"], transport["url"])

    def test_persistent_raw_tls_failure_stops_at_retry_budget(self):
        transport = {"provider": {"id": "ecommerce-vision"}, "protocol": "responses",
                     "url": "https://relay.test/v1/responses", "headers": {}, "model": "vision"}
        clients = [FakeAsyncClient(post_responses=[TLSFailingResponse(ssl.SSLError(1, "bad record mac"))])
                   for _ in range(3)]
        with patch.object(self.main.httpx, "AsyncClient", side_effect=clients) as factory, \
             patch.object(self.main.asyncio, "sleep", new_callable=AsyncMock) as sleep, \
             patch.object(self.main, "log_net_error"):
            with self.assertRaises(self.main.HTTPException) as raised:
                asyncio.run(self.main.request_llm_json(transport, [], retry_524=20))
        self.assertEqual(factory.call_count, 3)
        self.assertEqual(sleep.await_count, 2)
        self.assertEqual(raised.exception.status_code, 502)
        self.assertIn("TLS/SSL", raised.exception.detail)
        self.assertIn("已自动重试 2 次", raised.exception.detail)
        self.assertNotIn("解析上游响应失败", raised.exception.detail)

    def test_raw_certificate_verification_error_is_not_retried(self):
        transport = {"provider": {}, "protocol": "responses",
                     "url": "https://relay.test/v1/responses", "headers": {}, "model": "vision"}
        client = FakeAsyncClient(post_responses=[TLSFailingResponse(
            ssl.SSLCertVerificationError(1, "certificate verify failed"),
        )])
        with patch.object(self.main.httpx, "AsyncClient", return_value=client) as factory, \
             patch.object(self.main.asyncio, "sleep", new_callable=AsyncMock) as sleep, \
             patch.object(self.main, "log_net_error"):
            with self.assertRaises(self.main.HTTPException) as raised:
                asyncio.run(self.main.request_llm_json(transport, [], retry_524=2))
        self.assertEqual(factory.call_count, 1)
        sleep.assert_not_awaited()
        self.assertIn("证书校验失败", raised.exception.detail)

    def test_chat_completions_raw_tls_failure_uses_same_retry_path(self):
        failed = FakeAsyncClient()
        failed.post = AsyncMock(side_effect=ssl.SSLError(1, "bad record mac"))
        recovered = FakeAsyncClient(post_responses=[FakeResponse(200, {"choices": []})])
        transport = {"provider": {}, "protocol": "chat_completions",
                     "url": "https://relay.test/v1/chat/completions", "headers": {}, "model": "vision"}
        with patch.object(self.main.httpx, "AsyncClient", side_effect=[failed, recovered]), \
             patch.object(self.main.asyncio, "sleep", new_callable=AsyncMock), \
             patch.object(self.main, "log_net_error"):
            result = asyncio.run(self.main.request_llm_json(transport, [], retry_524=1))
        self.assertEqual(result, {"choices": []})
        failed.post.assert_awaited_once()
        self.assertEqual(len(recovered.requests), 1)

    def test_cancelled_stream_is_not_retried(self):
        transport = {"provider": {}, "protocol": "responses",
                     "url": "https://relay.test/v1/responses", "headers": {}, "model": "vision"}
        client = FakeAsyncClient(post_responses=[TLSFailingResponse(asyncio.CancelledError())])
        with patch.object(self.main.httpx, "AsyncClient", return_value=client) as factory, \
             patch.object(self.main.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(self.main.request_llm_json(transport, [], retry_524=2))
        self.assertEqual(factory.call_count, 1)
        sleep.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
