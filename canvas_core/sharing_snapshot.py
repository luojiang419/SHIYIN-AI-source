"""共享项目快照：清洗画布、收集并入库媒体、改写 URL、生成资源清单。

本模块不依赖 main.py。与账号目录相关的操作（URL 收集、路径解析、白名单）由调用方以回调提供，
并且必须在作者的 account_scope 内执行。
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator, Optional

from .shared_media import MediaTooLarge, SharedMedia, SharedMediaError

# 画布顶层只保留可复现编辑器状态的字段；其余（日志、看板位置、置顶、负责人、回收站标记等）不共享。
DROP_CANVAS_KEYS = {"logs", "project", "board_x", "board_y", "pinned", "color", "owner", "deleted_at", "revision", "id"}
SENSITIVE_KEY = re.compile(r"api[_-]?key|token|secret|password|cookie|authorization", re.IGNORECASE)
TOKEN_COUNT_KEY = re.compile(r"(max|min|prompt|completion|total|input|output|reasoning)[_-]?tokens?$", re.IGNORECASE)
LOCAL_PATH_KEYS = {"source_path", "sourcepath", "localpath", "local_path", "filepath", "file_path",
                   "absolute_path", "abs_path", "abspath", "workdir", "cwd"}
TASK_STATE_KEYS = {"canvastaskid", "recovertaskid", "canvastasktype"}
ABSOLUTE_PATH = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\|file:///)")
MAX_RESOURCES = 2000
MAX_RESOURCE_BYTES = 512 * 1024 * 1024
MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
SHARED_KINDS = {"image", "video", "audio"}
INGEST_WORKERS = max(2, min(8, (os.cpu_count() or 4)))


def _sensitive(key: str) -> bool:
    return bool(SENSITIVE_KEY.search(key)) and not TOKEN_COUNT_KEY.search(key)


def _clean(value: Any) -> Any:
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for key, child in value.items():
            text = str(key)
            lowered = text.lower()
            if _sensitive(text) or lowered in TASK_STATE_KEYS:
                continue
            if lowered in LOCAL_PATH_KEYS:
                continue
            if text == "_pending" and isinstance(child, list):
                result[text] = []
                continue
            result[text] = _clean(child)
        return result
    if isinstance(value, list):
        return [_clean(child) for child in value]
    if isinstance(value, str) and ABSOLUTE_PATH.match(value.strip()):
        return ""
    return value


def sanitize_canvas(canvas: dict[str, Any]) -> dict[str, Any]:
    """深拷贝并清洗：不含日志、本机路径、密钥类字段和生成中的占位。"""
    source = {key: value for key, value in canvas.items() if key not in DROP_CANVAS_KEYS}
    cleaned = _clean(copy.deepcopy(source))
    cleaned["nodes"] = [node for node in cleaned.get("nodes") or [] if isinstance(node, dict)]
    cleaned["connections"] = [link for link in cleaned.get("connections") or [] if isinstance(link, dict)]
    if not isinstance(cleaned.get("viewport"), dict):
        cleaned["viewport"] = {"x": 0, "y": 0, "scale": 1}
    return cleaned


def _strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value.strip()
    elif isinstance(value, dict):
        for child in value.values():
            yield from _strings(child)
    elif isinstance(value, list):
        for child in value:
            yield from _strings(child)


def candidate_urls(value: Any) -> list[str]:
    """只保留可能是媒体地址的去重字符串，避免对同一 URL 的数千次重复文件系统检查。"""
    seen: dict[str, None] = {}
    for text in _strings(value):
        if text and text[0] in "/h" and (text.startswith("/") or text.startswith(("http://", "https://"))):
            seen.setdefault(text, None)
    return list(seen)


def replace_urls(value: Any, mapping: dict[str, str]) -> Any:
    if isinstance(value, str):
        return mapping.get(value, mapping.get(value.strip(), value))
    if isinstance(value, dict):
        return {key: replace_urls(child, mapping) for key, child in value.items()}
    if isinstance(value, list):
        return [replace_urls(child, mapping) for child in value]
    return value


@dataclass
class SnapshotHost:
    """调用方（在作者 account_scope 内）提供的账号相关能力。"""
    collect_urls: Callable[[Any], list[str]]
    resolve_path: Callable[[str], Optional[str]]
    is_allowed: Callable[[str], bool]
    external_media: Callable[[str], Optional[dict]] = lambda _url: None


@dataclass
class Snapshot:
    canvas: dict[str, Any] = field(default_factory=dict)
    resources: list[dict[str, Any]] = field(default_factory=list)
    media: list[dict[str, Any]] = field(default_factory=list)  # 全部入库对象（含非图片/视频），拉取时按它复制
    shas: list[str] = field(default_factory=list)
    skipped: list[dict[str, str]] = field(default_factory=list)
    cover_url: str = ""
    node_count: int = 0
    image_count: int = 0
    video_count: int = 0
    content_hash: str = ""
    unchanged: bool = False


def _node_label(node: dict[str, Any], fallback: str) -> str:
    for key in ("name", "title", "label"):
        text = str(node.get(key) or "").strip()
        if text:
            return text[:160]
    return fallback


def collect_live(canvas: dict[str, Any], host: SnapshotHost) -> tuple[dict[str, Any], list[tuple[str, str, int]]]:
    """按作者当前保存的画布实时收集：返回 (清洗后的画布, [(原 URL, 绝对路径, 大小)])。
    拉取副本时用它，保证拿到的是此刻最新内容；不登记、不复制任何文件。"""
    cleaned = sanitize_canvas(canvas)
    sources: list[tuple[str, str, int]] = []
    candidates = candidate_urls(cleaned)
    external = {url: item for url in candidates if (item := host.external_media(url)) is not None}
    for url in host.collect_urls([url for url in candidates if url not in external]):
        path = host.resolve_path(url)
        if not path or not os.path.isfile(path) or not host.is_allowed(path):
            continue
        try:
            sources.append((url, path, os.path.getsize(path)))
        except OSError:
            continue
    hidden = {url: "" for url, item in external.items() if not item}
    return replace_urls(cleaned, hidden) if hidden else cleaned, sources


def build_snapshot(
    canvas: dict[str, Any], owner_id: str, host: SnapshotHost, media: SharedMedia, *,
    previous_hash: str = "", max_resources: int = MAX_RESOURCES, progress: Optional[Callable[[int, int], None]] = None,
    rewrite: bool = False,
    max_resource_bytes: int = MAX_RESOURCE_BYTES, max_total_bytes: int = MAX_TOTAL_BYTES,
) -> Snapshot:
    cleaned = sanitize_canvas(canvas)
    candidates = candidate_urls(cleaned)
    external = {url: item for url in candidates if (item := host.external_media(url)) is not None}
    urls = host.collect_urls([url for url in candidates if url not in external])
    result = Snapshot(node_count=len(cleaned["nodes"]))
    allowed: list[tuple[str, str, os.stat_result]] = []
    for url in urls:
        path = host.resolve_path(url)
        if not path or not os.path.isfile(path):
            continue
        if not host.is_allowed(path):
            # /static/assets 等应用自带资源对所有账号可见，保留原 URL 即可。
            continue
        try:
            info = os.stat(path)
        except OSError:
            continue
        allowed.append((url, path, info))
    # 内容哈希包含引用文件的大小与修改时间，原地覆盖同名文件也能触发重新共享。
    digest = hashlib.sha1(json.dumps(cleaned, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    for url, path, info in allowed:
        digest.update(f"|{url}|{info.st_size}|{info.st_mtime_ns}".encode("utf-8"))
    for url, item in external.items():
        digest.update(f"|{url}|{bool(item)}".encode("utf-8"))
    result.content_hash = digest.hexdigest()
    if previous_hash and previous_hash == result.content_hash:
        result.unchanged = True
        return result

    mapping: dict[str, str] = {url: item.get("url", "") for url, item in external.items()}
    by_url: dict[str, dict[str, Any]] = {url: item for url, item in external.items() if item}
    total = 0
    plan: list[tuple[str, str]] = []
    for index, (url, path, info) in enumerate(allowed):
        if index >= max_resources:
            result.skipped.append({"url": url, "reason": "资源数量超出限制"})
            continue
        if info.st_size > max_resource_bytes or total + info.st_size > max_total_bytes:
            result.skipped.append({"url": url, "reason": "文件过大未共享"})
            continue
        total += int(info.st_size)
        plan.append((url, path))
    # 登记只做 stat 与图片头部读取（不复制、不哈希、不探测视频），线程池并行；结果按原顺序合并。
    done = [0]
    done_lock = threading.Lock()

    def ingest_one(item: tuple[str, str]):
        try:
            return media.register(owner_id, item[1], max_bytes=max_resource_bytes), None
        except MediaTooLarge:
            return None, "文件过大未共享"
        except (SharedMediaError, OSError) as exc:
            return None, f"读取失败：{exc}"
        finally:
            with done_lock:
                done[0] += 1
                if progress:
                    progress(done[0], len(plan))

    if progress:
        progress(0, len(plan))
    with ThreadPoolExecutor(max_workers=INGEST_WORKERS, thread_name_prefix="share-ingest") as pool:
        outcomes = list(pool.map(ingest_one, plan))
    for (url, path), (stored, error) in zip(plan, outcomes):
        if error:
            result.skipped.append({"url": url, "reason": error})
            continue
        mapping[url] = stored["url"]
        by_url[url] = {**stored, "source_name": os.path.basename(path)}
    result.canvas = replace_urls(cleaned, mapping) if rewrite else {}

    seen: set[str] = set()
    for position, node in enumerate(cleaned["nodes"]):
        node_id = str(node.get("id") or "")
        label = _node_label(node, "")
        for text in _strings(node):
            stored = by_url.get(text)
            if not stored or stored["kind"] not in SHARED_KINDS or stored["sha"] in seen:
                continue
            seen.add(stored["sha"])
            result.resources.append({
                "sha": stored["sha"], "url": stored["url"], "kind": stored["kind"],
                "name": label or stored["source_name"], "width": stored["width"], "height": stored["height"],
                "duration": stored["duration"], "size": stored["size"], "node_id": node_id,
            })
    # 未归属到任何节点（例如只出现在顶层设置里）的媒体也要进入引用，避免被回收。
    result.shas = list(dict.fromkeys(item["sha"] for url, item in by_url.items() if url not in external))
    result.media = list({item["sha"]: {key: item[key] for key in ("sha", "ext", "kind", "size", "url")}
                         for url, item in by_url.items() if url not in external}.values())
    result.image_count = sum(1 for item in result.resources if item["kind"] == "image")
    result.video_count = sum(1 for item in result.resources if item["kind"] == "video")
    first_image = next((item for item in result.resources if item["kind"] == "image"), None)
    first_video = next((item for item in result.resources if item["kind"] == "video"), None)
    result.cover_url = (first_image or first_video or {}).get("url", "")
    return result
