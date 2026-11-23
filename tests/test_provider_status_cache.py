import asyncio
import time

import pytest

import main


@pytest.fixture(autouse=True)
def clean_cache():
    main.PROVIDER_STATUS_CACHE.clear()
    main.PROVIDER_STATUS_LOCKS.clear()
    main.RUNTIME_DISCOVERY_FAILURES.clear()
    yield
    main.PROVIDER_STATUS_CACHE.clear()
    main.PROVIDER_STATUS_LOCKS.clear()
    main.RUNTIME_DISCOVERY_FAILURES.clear()


def test_concurrent_status_requests_share_one_probe_and_result_is_cached():
    calls = []

    async def loader():
        calls.append(1)
        await asyncio.sleep(0.05)
        return {"available": True, "generation_enabled": True, "defaults": {}}

    async def scenario():
        results = await asyncio.gather(*(main.cached_provider_status(("k",), loader) for _ in range(5)))
        again = await main.cached_provider_status(("k",), loader)
        return results, again

    results, again = asyncio.run(scenario())
    assert len(calls) == 1
    assert all(item["available"] for item in results) and again["available"]
    results[0]["defaults"]["mutated"] = True
    assert "mutated" not in again["defaults"]


def test_failure_is_cached_briefly_and_expires():
    calls = []

    async def loader():
        calls.append(1)
        return {"available": False, "error": "down"}

    async def scenario():
        await main.cached_provider_status(("f",), loader)
        await main.cached_provider_status(("f",), loader)
        assert len(calls) == 1
        key = ("f",)
        main.PROVIDER_STATUS_CACHE[key] = (time.monotonic() - 1, main.PROVIDER_STATUS_CACHE[key][1])
        await main.cached_provider_status(key, loader)

    asyncio.run(scenario())
    assert len(calls) == 2
    assert main.PROVIDER_STATUS_FAILED_SECONDS <= 5


def test_credentials_digest_changes_with_key_and_hides_it():
    first = main.status_credentials_digest({"Authorization": "Bearer one"})
    second = main.status_credentials_digest({"Authorization": "Bearer two"})
    assert first != second
    assert "one" not in first and len(first) == 16
    assert main.status_credentials_digest({}) == main.status_credentials_digest(None)


def test_runtime_providers_skips_recently_failed_local_discovery(monkeypatch):
    calls = []

    async def fake_discover(provider, key, **kwargs):
        calls.append(provider["id"])
        raise OSError("unreachable")

    monkeypatch.setattr("canvas_core.image_workflow_provider.discover", fake_discover)
    monkeypatch.setattr(main, "load_api_providers", lambda: [{"id": "local-qwen-image", "enabled": True}])
    monkeypatch.setattr(main, "provider_env_key_value", lambda provider_id: "")
    monkeypatch.setattr(main, "runtime_api_providers", lambda: [])

    async def scenario():
        await main.runtime_providers()
        await main.runtime_providers()
        main.RUNTIME_DISCOVERY_FAILURES["local-qwen-image"] -= main.RUNTIME_DISCOVERY_RETRY_SECONDS + 1
        await main.runtime_providers()

    asyncio.run(scenario())
    assert calls == ["local-qwen-image", "local-qwen-image"]
