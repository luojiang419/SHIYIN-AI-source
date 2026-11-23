"""Shiying 换域名后历史配置、接口路径和已有密钥连续可用。"""
import asyncio
import json
from unittest.mock import Mock, patch

import httpx
import pytest

import main
from canvas_core.atlas import ai_provider


NEW_BASE = "https://api.tiantoken.com"


def shiying(items):
    return next(item for item in items if item["id"] == "shiying")


@pytest.mark.parametrize("old,expected", [
    ("", NEW_BASE),
    ("https://www.shiying-api.com", NEW_BASE),
    ("http://shiying-api.com/", NEW_BASE),
    ("www.shiying-api.com/v1/", NEW_BASE + "/v1"),
    ("https://WWW.SHIYING-API.COM/v1beta?route=image", NEW_BASE + "/v1beta?route=image"),
    (NEW_BASE, NEW_BASE),
    ("https://custom.example/v1", "https://custom.example/v1"),
    ("https://www.shiying-api.com.other.example", "https://www.shiying-api.com.other.example"),
])
def test_saved_address_migrates_without_changing_provider_settings(old, expected):
    saved = {"id": "shiying", "name": "我的图片平台", "base_url": old, "enabled": False,
             "primary": True, "image_models": ["custom-image"], "chat_models": ["custom-chat"]}
    before = dict(saved)
    normalized = main.normalize_provider(saved)
    assert normalized["base_url"] == expected
    for field in ("id", "name", "enabled", "primary", "image_models", "chat_models"):
        assert normalized[field] == saved[field]
    assert main.normalize_provider(normalized) == normalized
    assert saved == before


def test_new_install_and_merge_use_new_domain_and_keep_custom_models():
    assert shiying(main.default_api_providers())["base_url"] == NEW_BASE
    with patch.object(main.ADMIN_DATABASE, "get_setting", return_value={}):
        merged = main.merge_default_api_providers([{"id": "shiying", "base_url": "https://www.shiying-api.com",
                                                   "image_models": ["custom-image"]}])
        assert shiying(merged)["base_url"] == NEW_BASE
        assert shiying(merged)["image_models"] == ["custom-image", "gemini-3-pro-image-preview"]
        assert main.merge_default_api_providers(merged) == merged


def test_old_absolute_overrides_migrate_and_relative_paths_stay_usable():
    provider = main.normalize_provider({
        "id": "custom-shiying", "base_url": "https://shiying-api.com/v1",
        "image_generation_endpoint": "https://www.shiying-api.com/v1beta/models/test:generateContent",
        "image_edit_endpoint": "/v1/images/edits",
        "responses_endpoint": "https://shiying-api.com/v1/responses",
    })
    assert provider["base_url"] == NEW_BASE + "/v1"
    assert provider["image_generation_endpoint"] == NEW_BASE + "/v1beta/models/test:generateContent"
    assert provider["image_edit_endpoint"] == "/v1/images/edits"
    assert provider["responses_endpoint"] == NEW_BASE + "/v1/responses"


def test_existing_key_is_sent_to_new_domain_without_rewriting_secret_storage():
    saved = {"id": "shiying", "base_url": "https://www.shiying-api.com",
             "protocol": "gemini", "image_models": ["gemini-3-pro-image-preview"]}
    captured = []

    async def handler(request):
        captured.append(request)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [
            {"inlineData": {"mimeType": "image/png", "data": "dGVzdA=="}}
        ]}}]})

    async def run():
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        with patch.object(main.ADMIN_DATABASE, "load_providers", return_value=[saved]), \
             patch.object(main.ADMIN_DATABASE, "get_setting", return_value={}), \
             patch.object(main, "read_api_env_value", return_value="existing-test-key") as read, \
             patch.dict(main.os.environ, {"API_PROVIDER_SHIYING_KEY": ""}), \
             patch.object(main, "update_env_values") as write, \
             patch.object(main.httpx, "AsyncClient", return_value=client):
            provider = shiying(main.load_api_providers())
            public = main.public_provider(provider)
            assert public["has_key"] is True
            assert "existing-test-key" not in json.dumps(public)
            await main.generate_gemini_provider_image("测试", "1024x1024", "gemini-3-pro-image-preview", provider=provider)
            read.assert_any_call("API_PROVIDER_SHIYING_KEY")
            write.assert_not_called()

    asyncio.run(run())
    assert captured[0].url == NEW_BASE + "/v1beta/models/gemini-3-pro-image-preview:generateContent"
    assert captured[0].headers["x-goog-api-key"] == "existing-test-key"
    assert saved["base_url"] == "https://www.shiying-api.com"


def test_atlas_standalone_analysis_and_imgx_use_new_domain(tmp_path):
    image = tmp_path / "reference.png"
    image.write_bytes(b"test")
    previous = dict(ai_provider._runtime)
    ai_provider._runtime.clear()
    try:
        with patch.object(ai_provider, "credential", return_value="existing-test-key"), \
             patch.object(ai_provider.httpx, "post", return_value=httpx.Response(200, json={
                 "candidates": [{"content": {"parts": [{"text": "{}"}]}}]
             })) as post:
            assert ai_provider.analyze(image, "定位") == {}
            assert post.call_args.args[0].startswith(NEW_BASE + "/v1beta/models/")
            assert post.call_args.kwargs["headers"]["Authorization"] == "Bearer existing-test-key"

        (tmp_path / "manifest.json").write_text(json.dumps({
            "mode": "image-to-image", "referenceImages": [str(image.resolve())], "resolution": "2K", "succeeded": 0,
            "results": [{"error": "测试停止，不进行生成"}],
        }), encoding="utf-8")
        with patch.object(ai_provider, "credential", return_value="existing-test-key"), \
             patch.object(ai_provider, "script_path", return_value=image), \
             patch.object(ai_provider.shutil, "which", return_value="node"), \
             patch.object(ai_provider.subprocess, "run", return_value=Mock(returncode=1)) as run:
            with pytest.raises(ai_provider.ProviderError):
                ai_provider.generate("测试", [image], "1:1", tmp_path)
            args = run.call_args.args[0]
            assert args[args.index("--base-url") + 1] == NEW_BASE
            assert run.call_args.kwargs["env"]["SHIYING_API_KEY"] == "existing-test-key"
    finally:
        ai_provider._runtime.clear()
        ai_provider._runtime.update(previous)
