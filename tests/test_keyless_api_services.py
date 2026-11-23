import asyncio
import base64
import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from tests.test_api_model_discovery import CATALOG


class KeylessApiServiceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main = main

    def setUp(self):
        self.provider = {"id": "keyless-fixture", "name": "免 Key 算力", "protocol": "openai",
                         "base_url": "http://compute.example:7866/v1", "image_models": ["qwen-image-2.1"],
                         "video_models": ["video-fixture"], "chat_models": ["assistant-model"]}
        self.client_type = httpx.AsyncClient
        patcher = patch.object(self.main, "provider_env_key_value", return_value="")
        patcher.start()
        self.addCleanup(patcher.stop)

    def factory(self, handler):
        return lambda **kwargs: self.client_type(transport=httpx.MockTransport(handler), **kwargs)

    def assert_no_auth(self, request):
        self.assertNotIn("authorization", request.headers)
        self.assertNotIn("x-goog-api-key", request.headers)

    def test_empty_key_omits_auth_and_existing_keys_are_preserved(self):
        for protocol in ("openai", "gemini", "responses"):
            with self.subTest(protocol=protocol):
                provider = {**self.provider, "protocol": protocol}
                headers = self.main.api_headers(provider=provider)
                self.assertEqual(headers, {"Accept": "application/json", "Content-Type": "application/json"})
                self.assertEqual(self.main.upstream_model_headers("", protocol), {"Accept": "application/json"})
                with patch.object(self.main, "provider_env_key_value", return_value="fixture-key"):
                    headers = self.main.api_headers(provider=provider)
                name, value = ("x-goog-api-key", "fixture-key") if protocol == "gemini" else ("Authorization", "Bearer fixture-key")
                self.assertEqual(headers[name], value)
                self.assertEqual(self.main.upstream_model_headers("fixture-key", protocol)[name], value)

    def test_image_and_chat_are_ready_without_a_key(self):
        self.assertTrue(self.main.image_generation_readiness(self.provider)["ready"])
        self.assertTrue(self.main.chat_generation_readiness(self.provider)["ready"])
        self.assertFalse(self.main.image_generation_readiness({**self.provider, "base_url": ""})["ready"])
        self.assertFalse(self.main.image_generation_readiness({**self.provider, "enabled": False})["ready"])

    def test_new_and_saved_providers_fetch_and_verify_without_key(self):
        requests = []
        def handler(request):
            requests.append(request)
            self.assert_no_auth(request)
            self.assertEqual(request.method, "GET")
            self.assertEqual(request.url.path, "/v1/models")
            return httpx.Response(200, json=CATALOG)
        with patch.object(self.main.httpx, "AsyncClient", self.factory(handler)), patch.object(self.main, "get_api_provider_exact", return_value=self.provider):
            for kind, expected in (("image", "qwen-image-2.1"), ("video", "minimax-h3")):
                payload = self.main.TestConnectionPayload(base_url="compute.example:7866", model_type=kind)
                result = asyncio.run(self.main.fetch_upstream_models_from_payload(payload))
                self.assertEqual(result["all"], [expected])
                result = asyncio.run(self.main.test_provider_connection(payload))
                self.assertTrue(result["ok"])
                self.assertEqual(result["all"], [expected])
            saved = asyncio.run(self.main.fetch_upstream_models(self.provider["id"]))
            self.assertEqual(saved["total"], 3)
        self.assertEqual(len(requests), 5)

    def test_upstream_auth_rejection_is_not_protocol_fallback_or_success(self):
        for status in (401, 403):
            requests = []
            def handler(request):
                requests.append(request)
                self.assert_no_auth(request)
                return httpx.Response(status, json={"detail": "API Key required"})
            with self.subTest(status=status), patch.object(self.main.httpx, "AsyncClient", self.factory(handler)):
                payload = self.main.TestConnectionPayload(base_url=self.provider["base_url"])
                result = asyncio.run(self.main.test_provider_connection(payload))
                self.assertFalse(result["ok"])
                self.assertEqual(result["status"], status)
                self.assertIn("API Key required", result["message"])
                with self.assertRaises(self.main.HTTPException) as error:
                    asyncio.run(self.main.fetch_upstream_models_from_payload(payload))
                self.assertEqual(error.exception.status_code, status)
                self.assertIn("API Key required", error.exception.detail)
            self.assertEqual(len(requests), 2)

    def test_async_probe_accepts_no_key(self):
        def handler(request):
            self.assert_no_auth(request)
            self.assertIn("healthcheck_probe_do_not_submit", request.url.path)
            return httpx.Response(400, json={"error": {"message": "Invalid task id"}})
        with patch.object(self.main.httpx, "AsyncClient", self.factory(handler)):
            result = asyncio.run(self.main.probe_async_endpoint(self.main.TestConnectionPayload(base_url=self.provider["base_url"])))
        self.assertTrue(result["ok"])

    def test_image_generation_reaches_upstream_without_key(self):
        def handler(request):
            self.assert_no_auth(request)
            self.assertEqual(request.url.path, "/v1/images/generations")
            self.assertEqual(json.loads(request.content)["prompt"], "测试图片")
            return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(b"fixture-image").decode()}]})
        with patch.object(self.main, "get_api_provider", return_value=self.provider), patch.object(self.main.httpx, "AsyncClient", self.factory(handler)):
            image, _ = asyncio.run(self.main.generate_ai_image("测试图片", "512x512", "high", "qwen-image-2.1", provider_id=self.provider["id"]))
        self.assertEqual(base64.b64decode(image["value"]), b"fixture-image")

    def test_generic_video_generation_reaches_upstream_without_key(self):
        requests = []
        def handler(request):
            requests.append(request)
            self.assert_no_auth(request)
            self.assertEqual(request.method, "POST")
            return httpx.Response(200, json={"data": [{"url": "http://compute.example/output.mp4"}]})
        payload = self.main.CanvasVideoRequest(provider_id=self.provider["id"], model="video-fixture", prompt="测试视频")
        with patch.object(self.main, "get_api_provider", return_value=self.provider), patch.object(self.main.httpx, "AsyncClient", self.factory(handler)), patch.object(self.main, "save_remote_video_to_output", new=AsyncMock(return_value="/output/fixture.mp4")):
            result = asyncio.run(self.main.generate_canvas_video(payload))
        self.assertEqual(result["videos"], ["/output/fixture.mp4"])
        self.assertEqual(len(requests), 1)

    def test_h3_submit_and_query_accept_no_key(self):
        def handler(request):
            self.assert_no_auth(request)
            if request.method == "POST":
                self.assertEqual(request.url.path, "/api/generate")
                return httpx.Response(200, json={"id": "fixture", "status": "queued"})
            self.assertEqual(request.url.path, "/api/jobs/fixture")
            return httpx.Response(200, json={"status": "done", "output": "/outputs/fixture.mp4"})
        async def run():
            async with self.client_type(transport=httpx.MockTransport(handler)) as client:
                payload = self.main.CanvasVideoRequest(provider_id=self.provider["id"], model="minimax-h3", prompt="测试镜头")
                await self.main.submit_minimax_h3_video(client, payload, self.provider)
                result = await self.main.query_minimax_h3_video(client, "fixture", self.provider)
                self.assertEqual(result["_download_headers"], {})
        asyncio.run(run())
