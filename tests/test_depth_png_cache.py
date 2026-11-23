from concurrent.futures import ThreadPoolExecutor

import pytest

from canvas_core.depth_png_cache import DepthPNG, DepthPNGCache


def test_duplicate_requests_share_work():
    cache = DepthPNGCache()
    calls = []

    def create():
        calls.append(1)
        return DepthPNG(b"png", 20, 30)

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: cache.get_or_create("image", create), range(4)))
    assert len(calls) == 1
    assert sum(hit for _, hit in results) == 3
    assert all(value.width == 20 and value.height == 30 for value, _ in results)


def test_byte_limit_and_lru_eviction():
    cache = DepthPNGCache(max_bytes=6, max_entries=2)
    create = lambda: DepthPNG(b"png", 1, 1)
    cache.get_or_create("a", create)
    cache.get_or_create("b", create)
    assert cache.get_or_create("a", create)[1]
    cache.get_or_create("c", create)
    assert not cache.get_or_create("b", create)[1]
    assert cache._bytes <= 6
    assert len(cache._items) <= 2


def test_failed_or_oversized_results_are_not_cached():
    cache = DepthPNGCache(max_bytes=2)
    for _ in range(2):
        assert not cache.get_or_create("large", lambda: DepthPNG(b"png", 1, 1))[1]
    with pytest.raises(ValueError):
        cache.get_or_create("bad", lambda: (_ for _ in ()).throw(ValueError()))
    assert not cache.get_or_create("bad", lambda: DepthPNG(b"ok", 1, 1))[1]


def test_expired_results_are_discarded(monkeypatch):
    clock = [1]
    monkeypatch.setattr("canvas_core.depth_png_cache.monotonic", lambda: clock[0])
    cache = DepthPNGCache(ttl=5)
    create = lambda: DepthPNG(b"png", 1, 1)
    cache.get_or_create("a", create)
    clock[0] = 7
    assert not cache.get_or_create("a", create)[1]
    assert cache._bytes == 3
