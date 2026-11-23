import asyncio
import json
import subprocess
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch


ROOT = Path(__file__).resolve().parent.parent
CASES = {
    "": "",
    " 192.168.1.10:8080/ ": "http://192.168.1.10:8080",
    "115.231.35.105:7866/api": "http://115.231.35.105:7866/api",
    "localhost:11434/v1/": "http://localhost:11434/v1",
    "localhost:443/v1": "https://localhost:443/v1",
    "inference-server:8000": "http://inference-server:8000",
    "api.example.com": "https://api.example.com",
    "api.example.com:8080/v1": "http://api.example.com:8080/v1",
    "api.example.com:80/v1": "http://api.example.com:80/v1",
    "api.example.com:443/v1": "https://api.example.com:443/v1",
    "192.168.1.10:443": "https://192.168.1.10:443",
    "//api.example.com/v1/": "https://api.example.com/v1",
    "//127.0.0.1:8000": "http://127.0.0.1:8000",
    "[::1]:8000/v1": "http://[::1]:8000/v1",
    "http:/api.example.com/v1": "http://api.example.com/v1",
    "https//api.example.com/v1/": "https://api.example.com/v1",
    "https：／／api.example.com/v1": "https://api.example.com/v1",
    "192.168.1.10：8080/v1": "http://192.168.1.10:8080/v1",
    "HTTP://api.example.com:8080/custom/v2/": "http://api.example.com:8080/custom/v2",
    "https://192.168.1.10:8080/custom": "https://192.168.1.10:8080/custom",
    "https://api.example.com/v1?route=custom": "https://api.example.com/v1?route=custom",
    "https://api.example.com/v1/?route=custom": "https://api.example.com/v1/?route=custom",
}
INVALID = [
    "api.example.com:65536", "localhost:abc", "localhost:0", "/v1",
    "ftp://api.example.com", "file:///tmp/api", "https://user:pass@example.com",
    "192.168.1.999:8000", "api.example.com /v1", "https://:8080",
]


class ApiBaseUrlTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main = main

    def test_backend_normalization_and_invalid_input(self):
        for raw, expected in CASES.items():
            with self.subTest(raw=raw):
                self.assertEqual(self.main.normalize_api_base_url(raw), expected)
                self.assertEqual(self.main.normalize_api_base_url(expected), expected)
        for raw in INVALID:
            with self.subTest(invalid=raw), self.assertRaises(self.main.HTTPException):
                self.main.normalize_api_base_url(raw)

    def test_frontend_matches_backend_and_preserves_special_providers(self):
        source = (ROOT / "static/js/api-settings.js").read_text(encoding="utf-8")
        start = source.index("function normalizeApiBaseUrl(")
        end = source.index("function normalizeLocalVisionBaseInput(", start)
        script = source[start:end] + """
const assert = require('node:assert/strict');
const {cases,invalid} = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
for(const [raw,expected] of Object.entries(cases)) {
  assert.equal(normalizeApiBaseUrl(raw),expected,raw);
  assert.equal(normalizeApiBaseUrl(expected),expected,'idempotent: '+raw);
}
for(const raw of invalid) assert.throws(()=>normalizeApiBaseUrl(raw),undefined,raw);
assert.equal(normalizeOpenAiCompatibleBaseUrl('localhost:1234'),'http://localhost:1234/v1');
assert.equal(normalizeOpenAiCompatibleBaseUrl('vision.example.com:8443'),'https://vision.example.com:8443/v1');
assert.equal(normalizeApiBaseUrl('h3.example.com','http'),'http://h3.example.com');
assert.equal(normalizeApiBaseUrl('https://h3.example.com','http'),'https://h3.example.com');
"""
        result = subprocess.run(["node", "-e", script], input=json.dumps({"cases": CASES, "invalid": INVALID}), text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_provider_save_uses_normalized_address_without_guessing_path(self):
        for raw, expected in CASES.items():
            with self.subTest(raw=raw):
                provider = self.main.normalize_provider({"id": "custom", "base_url": raw})
                self.assertEqual(provider["base_url"], expected)
        self.assertEqual(self.main.normalize_minimax_h3_base_url("h3.example.com"), "http://h3.example.com")
        self.assertEqual(self.main.normalize_openai_compatible_base_url("localhost:1234"), "http://localhost:1234/v1")

    def test_test_fetch_and_protocol_probe_use_normalized_address(self):
        probe = {"status": 200, "all": ["chat-model"], "model_count": 1, "chat_models": ["chat-model"]}
        models = AsyncMock(return_value=(True, probe))
        responses = AsyncMock(return_value=(True, probe))
        payload = self.main.TestConnectionPayload(base_url="api.example.com:8080/v1", api_key="test-key", protocol="responses")
        with patch.object(self.main, "probe_openai_models_endpoint", models), patch.object(self.main, "probe_responses_endpoint", responses):
            self.assertTrue(asyncio.run(self.main.test_provider_connection(payload))["ok"])
            self.assertEqual(asyncio.run(self.main.fetch_models_from_upstream(payload.base_url, "test-key", "responses"))["total"], 1)
            self.assertTrue(asyncio.run(self.main.probe_async_endpoint(payload))["ok"])
        for call in models.await_args_list + responses.await_args_list:
            self.assertEqual(call.args[1], "http://api.example.com:8080/v1")
        self.assertEqual(models.await_count, 2)
        self.assertEqual(responses.await_count, 2)
