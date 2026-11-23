"""全画面深度PNG的进程内有界缓存；不落盘、不保存原图。"""
from collections import OrderedDict
from dataclasses import dataclass
from threading import Lock
from time import monotonic
from typing import Callable


@dataclass(frozen=True)
class DepthPNG:
    data: bytes
    width: int
    height: int


class DepthPNGCache:
    def __init__(self, max_bytes=32 * 1024 * 1024, max_entries=16, ttl=1800):
        self.max_bytes = max_bytes
        self.max_entries = max_entries
        self.ttl = ttl
        self._items = OrderedDict()
        self._bytes = 0
        self._lock = Lock()

    def get_or_create(self, key: str, create: Callable[[], DepthPNG]):
        # 推理本身串行；相同输入并发打开时只计算一次。
        with self._lock:
            now = monotonic()
            for old_key, (expires, value) in list(self._items.items()):
                if expires <= now:
                    self._bytes -= len(value.data)
                    del self._items[old_key]
            if key in self._items:
                _, value = self._items[key]
                self._items.move_to_end(key)
                return value, True
            value = create()
            if len(value.data) <= self.max_bytes and self.max_entries > 0:
                while self._items and (self._bytes + len(value.data) > self.max_bytes
                                       or len(self._items) >= self.max_entries):
                    _, (_, oldest) = self._items.popitem(last=False)
                    self._bytes -= len(oldest.data)
                self._items[key] = (monotonic() + self.ttl, value)
                self._bytes += len(value.data)
            return value, False
