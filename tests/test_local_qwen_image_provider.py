import os
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from PIL import Image


class LocalQwenImageProviderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main

        cls.main = main

    def test_local_image_provider_is_selectable_without_api_key(self):
        provider = next(item for item in self.main.load_api_providers() if item["id"] == "local-qwen-image")
        with patch.dict(os.environ, {"API_PROVIDER_LOCAL_QWEN_IMAGE_KEY": ""}):
            selected = self.main.resolve_image_generation_selection(
                "local-qwen-image", "qwen-image-2.1-UC-Q6_K.gguf", [provider]
            )
            headers = self.main.api_headers(provider=provider, model=selected["model"])
        self.assertEqual(selected["provider_id"], "local-qwen-image")
        self.assertEqual(selected["model"], "qwen-image-2.1-UC-Q6_K.gguf")
        self.assertNotIn("Authorization", headers)

    def test_nonlocal_endpoint_still_requires_api_key(self):
        provider = next(item for item in self.main.load_api_providers() if item["id"] == "local-qwen-image")
        provider = {**provider, "base_url": "https://example.com"}
        with patch.dict(os.environ, {"API_PROVIDER_LOCAL_QWEN_IMAGE_KEY": ""}):
            with self.assertRaises(self.main.HTTPException):
                self.main.api_headers(provider=provider, model="qwen-image-2.1-UC-Q6_K.gguf")

    def test_ecommerce_route_keeps_local_qwen_with_or_without_key(self):
        provider = next(item for item in self.main.load_api_providers() if item["id"] == "local-qwen-image")
        provider = {**provider, "base_url": "http://127.0.0.1:8192"}
        for key in ("", "configured-key"):
            with self.subTest(has_key=bool(key)), \
                 patch.object(self.main, "load_api_providers", return_value=[provider]), \
                 patch.object(self.main, "provider_env_key_value", return_value=key):
                self.assertEqual(self.main.configured_ecommerce_providers(), [provider])
                snapshot = self.main.prepare_ecommerce_request(self.main.EcommerceTaskRequest(
                    operation="universal", inputs=[], provider_id=provider["id"],
                    model=self.main.LOCAL_QWEN_IMAGE_MODEL, count=1,
                    options={"prompt_policy": "lookbook", "instruction": "Create one fashion image"},
                ))
                self.assertEqual(snapshot["route_candidates"][0]["provider_id"], provider["id"])
        with patch.object(self.main, "load_api_providers", return_value=[{**provider, "base_url": "https://example.com"}]), \
             patch.object(self.main, "provider_env_key_value", return_value=""):
            self.assertEqual(self.main.configured_ecommerce_providers(), [])
        with patch.object(self.main, "load_api_providers", return_value=[{**provider, "enabled": False}]), \
             patch.object(self.main, "provider_env_key_value", return_value="configured-key"):
            self.assertEqual(self.main.configured_ecommerce_providers(), [])

    def test_qwen_preflight_uses_saved_port_key_and_bypasses_proxy(self):
        provider = {"id": "local-qwen-image", "base_url": "http://127.0.0.1:8192/v1"}
        observed = {}
        original_client = httpx.AsyncClient

        def handle(request):
            observed["url"] = str(request.url)
            observed["authorization"] = request.headers.get("authorization")
            return httpx.Response(200, json={"data": []})

        def client_factory(**kwargs):
            observed["trust_env"] = kwargs.get("trust_env")
            return original_client(transport=httpx.MockTransport(handle), **kwargs)

        with patch.object(self.main, "get_api_provider", return_value=provider), \
             patch.object(self.main.httpx, "AsyncClient", side_effect=client_factory), \
             patch.dict(os.environ, {"API_PROVIDER_LOCAL_QWEN_IMAGE_KEY": "configured-key"}):
            asyncio.run(self.main.preflight_local_qwen_ecommerce({"route_candidates": [{"provider_id": "local-qwen-image"}]}))
        self.assertEqual(observed["url"], "http://127.0.0.1:8192/v1/models")
        self.assertEqual(observed["authorization"], "Bearer configured-key")
        self.assertFalse(observed["trust_env"])

    def test_qwen_preflight_reports_connection_and_auth_failures(self):
        provider = {"id": "local-qwen-image", "base_url": "http://127.0.0.1:8192"}
        original_client = httpx.AsyncClient
        for failure, expected_status, message in (("offline", 503, "8192/v1/models"), (401, 400, "API Key"), (500, 503, "HTTP 500")):
            with self.subTest(failure=failure):
                def handle(request):
                    if failure == "offline":
                        raise httpx.ConnectError("connection refused", request=request)
                    return httpx.Response(failure)

                def client_factory(**kwargs):
                    return original_client(transport=httpx.MockTransport(handle), **kwargs)

                with patch.object(self.main, "get_api_provider", return_value=provider), \
                     patch.object(self.main.httpx, "AsyncClient", side_effect=client_factory), \
                     patch.dict(os.environ, {"API_PROVIDER_LOCAL_QWEN_IMAGE_KEY": ""}):
                    with self.assertRaises(self.main.HTTPException) as raised:
                        asyncio.run(self.main.preflight_local_qwen_ecommerce({"route_candidates": [{"provider_id": "local-qwen-image"}]}))
                self.assertEqual(raised.exception.status_code, expected_status)
                self.assertIn(message, raised.exception.detail)

    def test_offline_qwen_rejects_task_before_queueing_or_story_work(self):
        async def offline(_snapshot):
            raise self.main.HTTPException(status_code=503, detail="Qwen service offline")
        with patch.object(self.main, "ensure_ecommerce_tasks_loaded"), \
             patch.object(self.main, "prepare_ecommerce_request", return_value={}), \
             patch.object(self.main, "preflight_local_qwen_ecommerce", side_effect=offline), \
             patch.object(self.main, "run_ecommerce_task") as run:
            with self.assertRaises(self.main.HTTPException):
                asyncio.run(self.main.create_ecommerce_task(self.main.EcommerceTaskRequest(operation="universal", inputs=[])))
            run.assert_not_called()

    def test_other_providers_are_not_probed(self):
        with patch.object(self.main.httpx, "AsyncClient") as client:
            asyncio.run(self.main.preflight_local_qwen_ecommerce({"route_candidates": [{"provider_id": "shiying"}]}))
            client.assert_not_called()

    def test_existing_generation_call_sends_local_b64_request(self):
        provider = next(item for item in self.main.load_api_providers() if item["id"] == "local-qwen-image")
        observed = {}
        original_client = httpx.AsyncClient

        def handle(request):
            observed["path"] = request.url.path
            observed["headers"] = dict(request.headers)
            observed["body"] = json.loads(request.content)
            return httpx.Response(200, json={"data": [{"b64_json": "AQID"}]})

        def client_factory(**kwargs):
            observed["trust_env"] = kwargs.get("trust_env")
            return original_client(transport=httpx.MockTransport(handle), **kwargs)

        with patch.object(self.main, "get_api_provider", return_value=provider), \
             patch.object(self.main.httpx, "AsyncClient", side_effect=client_factory), \
             patch.dict(os.environ, {"API_PROVIDER_LOCAL_QWEN_IMAGE_KEY": ""}):
            image, _ = asyncio.run(self.main.generate_ai_image(
                "A red apple", "512x512", "low", "qwen-image-2.1-UC-Q6_K.gguf",
                provider_id="local-qwen-image"
            ))
        self.assertEqual(observed["path"], "/v1/images/generations")
        self.assertEqual(observed["body"]["response_format"], "b64_json")
        self.assertEqual(observed["body"]["size"], "512x512")
        self.assertFalse(observed["trust_env"])
        self.assertNotIn("authorization", observed["headers"])
        self.assertEqual(image, {"type": "b64", "value": "AQID", "mime_type": "image/png"})

    def test_existing_edit_call_uses_multipart_and_b64(self):
        provider = next(item for item in self.main.load_api_providers() if item["id"] == "local-qwen-image")
        observed = {}
        original_client = httpx.AsyncClient

        def handle(request):
            observed["path"] = request.url.path
            observed["body"] = request.content
            observed["authorization"] = request.headers.get("authorization")
            return httpx.Response(200, json={"data": [{"b64_json": "AQID"}]})

        def client_factory(**kwargs):
            observed["trust_env"] = kwargs.get("trust_env")
            return original_client(transport=httpx.MockTransport(handle), **kwargs)

        with tempfile.TemporaryDirectory() as temporary:
            image_path = Path(temporary) / "reference.png"
            Image.new("RGB", (512, 512), "white").save(image_path)
            with patch.object(self.main, "get_api_provider", return_value=provider), \
                 patch.object(self.main, "output_file_from_url", return_value=str(image_path)), \
                 patch.object(self.main.httpx, "AsyncClient", side_effect=client_factory), \
                 patch.dict(os.environ, {"API_PROVIDER_LOCAL_QWEN_IMAGE_KEY": "configured-key"}):
                image, _ = asyncio.run(self.main.generate_ai_image(
                    "Edit this image", "512x512", "low", "qwen-image-2.1-UC-Q6_K.gguf",
                    reference_images=[{"url": "/reference.png", "kind": "image"}],
                    provider_id="local-qwen-image"
                ))
        self.assertEqual(observed["path"], "/v1/images/edits")
        self.assertIn(b'name="response_format"', observed["body"])
        self.assertIn(b"b64_json", observed["body"])
        self.assertIn(b'name="image"', observed["body"])
        self.assertEqual(observed["authorization"], "Bearer configured-key")
        self.assertFalse(observed["trust_env"])
        self.assertEqual(image, {"type": "b64", "value": "AQID", "mime_type": "image/png"})

    def test_local_generation_falls_back_when_prompt_optimizer_fails(self):
        async def unavailable(*_args, **_kwargs):
            return {"metadata": {"status": "failed", "error": "unavailable"}}

        payload = self.main.OnlineImageRequest(
            prompt="A red apple", provider_id="local-qwen-image", auto_optimize_prompt=True
        )
        with patch.object(self.main, "optimize_image_prompt", side_effect=unavailable):
            result = asyncio.run(self.main.prepare_image_generation_prompt(
                payload, {"provider_id": "local-qwen-image", "model": "qwen-image-2.1-UC-Q6_K.gguf"}
            ))
            self.assertEqual(result["prompt"], "A red apple")
            self.assertEqual(result["metadata"]["status"], "fallback-local")
            result = asyncio.run(self.main.prepare_image_generation_prompt(
                payload, {"provider_id": "shiying", "model": "gemini-3-pro-image-preview"}
            ))
            self.assertEqual(result["prompt"], "A red apple")
            self.assertEqual(result["metadata"]["status"], "fallback")


if __name__ == "__main__":
    unittest.main()
