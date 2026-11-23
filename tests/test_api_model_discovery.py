import asyncio
import unittest
from unittest.mock import patch

import httpx


CATALOG = {"data": [
    {"id": "qwen-image-2.1", "type": "image"},
    {"id": "minimax-h3", "type": "video"},
    {"id": "assistant-model", "type": "chat"},
]}


class ApiModelDiscoveryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main = main

    def test_workbench_queries_only_supported_type_and_filters_response(self):
        client_type = httpx.AsyncClient
        for kind, expected in [("image", "qwen-image-2.1"), ("video", "minimax-h3"), ("chat", "assistant-model")]:
            with self.subTest(kind=kind):
                def handler(request):
                    self.assertEqual(request.url.params.get("type"), kind if kind != "chat" else None)
                    # 同时覆盖上游忽略筛选参数的情况。
                    return httpx.Response(200, json=CATALOG)
                def factory(**kwargs):
                    return client_type(transport=httpx.MockTransport(handler), **kwargs)
                payload = self.main.TestConnectionPayload(base_url="node:7860/v1", api_key="sk-shiying-fixture-only", model_type=kind)
                with patch.object(self.main.httpx, "AsyncClient", factory):
                    result = asyncio.run(self.main.fetch_upstream_models_from_payload(payload))
                self.assertEqual(result["all"], [expected])
                self.assertEqual(result["total"], 1)
                for other in ["image", "video", "chat"]:
                    self.assertEqual(result[f"{other}_models"], [expected] if other == kind else [])

    def test_generic_api_is_filtered_without_unknown_query_parameters(self):
        client_type = httpx.AsyncClient
        def handler(request):
            self.assertFalse(request.url.query)
            return httpx.Response(200, json=CATALOG)
        with patch.object(self.main.httpx, "AsyncClient", lambda **kwargs: client_type(transport=httpx.MockTransport(handler), **kwargs)):
            result = asyncio.run(self.main.fetch_models_from_upstream("https://api.example/v1", "generic-key", model_type="video"))
        self.assertEqual(result["all"], ["minimax-h3"])
        self.assertEqual(result["image_models"], [])

    def test_connection_results_use_the_requested_type(self):
        async def probe(_payload):
            return {"ok": True, "model_count": 3, "image_models": ["image"], "video_models": ["video"], "chat_models": ["chat"], "all": ["image", "video", "chat"]}
        with patch.object(self.main, "_test_provider_connection", probe):
            result = asyncio.run(self.main.test_provider_connection(self.main.TestConnectionPayload(model_type="image")))
        self.assertEqual(result["model_count"], 1)
        self.assertEqual(result["all"], ["image"])
        self.assertEqual(result["video_models"], [])

    def test_invalid_scope_is_rejected_before_contacting_upstream(self):
        with patch.object(self.main.httpx, "AsyncClient") as client:
            with self.assertRaises(self.main.HTTPException):
                asyncio.run(self.main.fetch_models_from_upstream("https://api.example/v1", "key", model_type="unknown"))
            with self.assertRaises(self.main.HTTPException):
                asyncio.run(self.main.test_provider_connection(self.main.TestConnectionPayload(model_type="unknown")))
        client.assert_not_called()
