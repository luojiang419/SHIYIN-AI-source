"""有界账号快照：业务修订号变化立即失效，外部文件变化最多滞后 TTL。"""
from __future__ import annotations
import copy
import hashlib
import os
import threading
import time
from collections import OrderedDict
from canvas_core.media_integrity import _file_image_info
def database_stamp(path) -> tuple:
    result = []
    for filename in (os.fspath(path), os.fspath(path) + "-wal"):
        try:
            stat = os.stat(filename)
            result.append((stat.st_mtime_ns, stat.st_size))
        except OSError:
            result.append(None)
    return tuple(result)
def revision_token(stamp) -> str:
    """把快照版本戳压缩成可公开的短修订号；只用于比较是否变化。"""
    return hashlib.sha1(repr(stamp).encode("utf-8", "surrogatepass")).hexdigest()[:20]
class WorksSnapshotCache:
    def __init__(self, capacity=8, ttl=10.0):
        self.capacity, self.ttl = capacity, ttl
        self._entries = OrderedDict()
        self._lock = threading.Lock()
        # 固定数量的锁避免账号增长导致无界锁表；不同账号可并行重建。
        self._build_locks = [threading.Lock() for _ in range(32)]
    def get(self, key, stamp, build, *, shared=False):
        """shared=True 时返回缓存对象本身，调用方必须只读并自行复制要修改的条目。"""
        result = copy.deepcopy if not shared else (lambda value: value)
        with self._build_locks[hash(key) % len(self._build_locks)]:
            version = stamp()
            with self._lock:
                entry = self._entries.get(key)
                if entry and entry[0] == version and time.monotonic() - entry[1] < self.ttl:
                    self._entries.move_to_end(key)
                    return result(entry[2])
            value = build()
            # 构建期间若有新提交，不能把旧快照标成新版本。
            if stamp() == version:
                with self._lock:
                    self._entries[key] = (version, time.monotonic(), value)
                    self._entries.move_to_end(key)
                    while len(self._entries) > self.capacity:
                        self._entries.popitem(last=False)
            return result(value)
    def version_of(self, key, value):
        """返回 value 对应的缓存版本；value 不是当前缓存对象（未入缓存或已被替换）时返回 None。"""
        with self._lock:
            entry = self._entries.get(key)
        return entry[0] if entry and entry[2] is value else None
    def clear(self):
        with self._lock:
            self._entries.clear()
class MediaProbeCache:
    """按 绝对路径+mtime+size 缓存图片格式探测，快照重建时每个文件只需一次 stat。"""
    def __init__(self, capacity=50000):
        self.capacity = capacity
        self._entries = OrderedDict()
        self._lock = threading.Lock()
    def probe(self, path):
        """返回 (os.stat_result, 图片格式信息或 None)；文件不可访问时返回 None。"""
        try:
            stat = os.stat(path)
        except (OSError, TypeError, ValueError):
            return None
        key = os.path.abspath(os.fspath(path))
        signature = (stat.st_mtime_ns, stat.st_size)
        with self._lock:
            cached = self._entries.get(key)
            if cached and cached[0] == signature:
                self._entries.move_to_end(key)
                return stat, cached[1]
        info = _file_image_info(key, stat.st_mtime_ns, stat.st_size)
        with self._lock:
            self._entries[key] = (signature, info)
            self._entries.move_to_end(key)
            while len(self._entries) > self.capacity:
                self._entries.popitem(last=False)
        return stat, info
    def clear(self):
        with self._lock:
            self._entries.clear()
MEDIA_PROBE_CACHE = MediaProbeCache()
def probe_media_file(path):
    return MEDIA_PROBE_CACHE.probe(path)
