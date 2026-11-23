"""共享媒体：引用作者账号里的原文件，不复制。

主机是服务端，所有账号的数据都在同一台机器上，所以共享只登记“哪个账号的哪个文件”，
由 /shared-media/<id>.<后缀> 直接读取原文件：作者修改后其他账号立即看到最新内容，不额外占用磁盘。
拉取到本地时用硬链接放进接收者目录（同一磁盘上不占空间），跨磁盘才退回复制。

安全约束：
- 登记和每次读取都校验文件仍在作者账号的媒体根目录内；
- 只有仍被共享项目/共享作品引用的文件才能读取，取消共享后立即 404；
- 回收只删除数据库登记，**永远不删除作者的文件**；只有旧版内容寻址副本（path 为空）才会删除其共享库内的文件。
"""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import stat
import threading
import time
import urllib.parse
import uuid
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterable, Iterator, Optional

from .sharing_store import SharingStore, now_ms

SHARED_MEDIA_PREFIX = "/shared-media/"
# 新版 id 为 32 位十六进制（由账号与路径派生）；旧版内容寻址文件名为 64 位 sha256，继续可读。
SHARED_MEDIA_NAME = re.compile(r"^(?:[0-9a-f]{32}|[0-9a-f]{64})\.[a-z0-9]{1,8}$")
ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000
CHUNK = 1024 * 1024
ROOTS_TTL_SECONDS = 30.0

IMAGE_EXTENSIONS = {"png", "jpg", "webp", "gif", "bmp", "tiff", "avif"}
VIDEO_EXTENSIONS = {"mp4", "webm", "mov", "m4v", "avi", "mkv", "flv"}
AUDIO_EXTENSIONS = {"mp3", "wav", "m4a", "aac", "ogg", "flac"}
_ALIASES = {"jpeg": "jpg", "jpe": "jpg", "tif": "tiff"}


class SharedMediaError(ValueError):
    pass


class MediaTooLarge(SharedMediaError):
    pass


def media_kind_for_extension(ext: str) -> str:
    if ext in IMAGE_EXTENSIONS:
        return "image"
    if ext in VIDEO_EXTENSIONS:
        return "video"
    if ext in AUDIO_EXTENSIONS:
        return "audio"
    return "file"


def clean_extension(value: str) -> str:
    text = re.sub(r"[^0-9a-z]", "", str(value or "").lower().lstrip("."))[:8]
    text = _ALIASES.get(text, text)
    return text or "bin"


def image_dimensions(path: str) -> tuple[int, int, str]:
    """(宽, 高, 按内容检测的后缀)；不是图片时返回 (0, 0, "")。只读文件头，不解码像素。"""
    try:
        from PIL import Image
        with Image.open(path) as image:
            ext = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp", "GIF": "gif", "BMP": "bmp",
                   "TIFF": "tiff", "AVIF": "avif"}.get(image.format or "", "")
            return int(image.width), int(image.height), ext
    except Exception:  # noqa: BLE001 - 无法识别时只是缺少尺寸，不阻断共享
        return 0, 0, ""


def link_or_copy(source: str | os.PathLike, destination: str | os.PathLike) -> str:
    """把 source 放到 destination：优先硬链接（同卷不占空间），失败（跨卷等）退回复制。
    目的文件已是同一个文件时什么都不做；已存在但不同（作者替换过文件）则重新链接，保证拿到最新。"""
    source, destination = Path(source), Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        try:
            if os.path.samefile(source, destination):
                return "reused"
        except OSError:
            pass
        os.chmod(destination, stat.S_IWRITE | stat.S_IREAD)
        destination.unlink()
    try:
        os.link(source, destination)
        return "linked"
    except OSError:
        pass
    temp = destination.with_name(f".{destination.name}.{uuid.uuid4().hex[:8]}.part")
    try:
        shutil.copyfile(source, temp)
        os.replace(temp, destination)
        os.chmod(destination, stat.S_IWRITE | stat.S_IREAD)
        return "copied"
    finally:
        temp.unlink(missing_ok=True)


def same_volume(first: str | os.PathLike, second: str | os.PathLike) -> bool:
    """second 目录（可能尚不存在）与 first 文件是否在同一磁盘，决定能否硬链接。"""
    probe = Path(second)
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    try:
        return os.stat(first).st_dev == os.stat(probe).st_dev
    except OSError:
        return False


class SharedMedia:
    def __init__(self, root: Path | str, store: SharingStore,
                 probe_video: Optional[Callable[[str], tuple[int, int, float]]] = None,
                 owner_roots: Optional[Callable[[str], list[str]]] = None) -> None:
        self.root = Path(root)
        self.media_root = self.root / "media"          # 旧版内容寻址副本所在目录（只读兼容）
        self.media_root.mkdir(parents=True, exist_ok=True)
        self.store = store
        self.probe_video = probe_video
        self.owner_roots = owner_roots
        self._lease_lock = threading.Lock()
        self._leases: Counter[str] = Counter()
        self._roots_cache: dict[str, tuple[float, list[str]]] = {}
        self._roots_lock = threading.Lock()
        self._disabled_owners: set[str] = set(store.disabled_owners())

    # ---- 标识与 URL ----
    @staticmethod
    def file_id(owner_id: str, path: str | os.PathLike) -> str:
        key = f"{owner_id}|{os.path.normcase(os.path.realpath(os.fspath(path)))}"
        return hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]

    @staticmethod
    def url_for(file_id: str, ext: str) -> str:
        return f"{SHARED_MEDIA_PREFIX}{file_id}.{ext}"

    def set_owner_disabled(self, owner_id: str, disabled: bool) -> None:
        if disabled:
            self._disabled_owners.add(owner_id)
        else:
            self._disabled_owners.discard(owner_id)

    def path_for(self, sha: str, ext: str) -> Path:
        """旧版内容寻址副本的位置。"""
        return self.media_root / sha[:2] / f"{sha}.{ext}"

    # ---- 登记（不复制、不哈希） ----
    def register(self, owner_id: str, source: str | os.PathLike, *, probe: bool = False,
                 max_bytes: int = 512 * 1024 * 1024) -> dict:
        """登记作者账号内的一个文件，返回共享用的描述。文件大小与修改时间没变时直接复用上次的尺寸信息。"""
        path = os.path.realpath(os.fspath(source))
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode):
            raise SharedMediaError("不是普通文件")
        if info.st_size > max_bytes:
            raise MediaTooLarge("文件超过共享大小限制")
        file_id = self.file_id(owner_id, path)
        known = self.store.media_object(file_id)
        if (known and known["path"] == path and int(known["size"]) == info.st_size
                and int(known["mtime_ns"]) == info.st_mtime_ns and (not probe or known["kind"] != "video" or known["duration"] > 0)):
            self.store.add_media_object(file_id=file_id, ext=known["ext"], kind=known["kind"], size=info.st_size,
                                        width=known["width"], height=known["height"], duration=known["duration"],
                                        owner_id=owner_id, path=path, mtime_ns=info.st_mtime_ns)
            return self._describe(known)
        suffix = clean_extension(Path(path).suffix)
        width, height, detected = image_dimensions(path)
        ext = detected or suffix
        kind = media_kind_for_extension(ext)
        duration = 0.0
        if kind == "video" and probe and self.probe_video:
            try:
                probed = self.probe_video(path)
                width, height, duration = int(probed[0] or 0), int(probed[1] or 0), float(probed[2] or 0.0)
            except Exception:  # noqa: BLE001 - 探测失败只记 0，不阻断共享
                pass
        self.store.add_media_object(file_id=file_id, ext=ext, kind=kind, size=info.st_size, width=width, height=height,
                                    duration=duration, owner_id=owner_id, path=path, mtime_ns=info.st_mtime_ns)
        return self._describe({"sha": file_id, "ext": ext, "kind": kind, "size": info.st_size,
                               "width": width, "height": height, "duration": duration})

    def _describe(self, row: dict) -> dict:
        return {"sha": row["sha"], "ext": row["ext"], "kind": row["kind"], "size": int(row["size"]),
                "width": int(row.get("width") or 0), "height": int(row.get("height") or 0),
                "duration": float(row.get("duration") or 0.0), "url": self.url_for(row["sha"], row["ext"])}

    # ---- 读取 ----
    def _roots(self, owner_id: str) -> list[str]:
        now = time.monotonic()
        with self._roots_lock:
            cached = self._roots_cache.get(owner_id)
            if cached and now - cached[0] < ROOTS_TTL_SECONDS:
                return cached[1]
        roots = [os.path.realpath(item) for item in (self.owner_roots(owner_id) if self.owner_roots else [])]
        with self._roots_lock:
            self._roots_cache[owner_id] = (now, roots)
        return roots

    @staticmethod
    def _under(root: str, path: str) -> bool:
        try:
            return os.path.commonpath([os.path.normcase(root), os.path.normcase(path)]) == os.path.normcase(root)
        except ValueError:
            return False

    def file_from_url(self, url: object) -> Optional[Path]:
        """只读路径使用：把 /shared-media/<id>.<ext> 解析为文件。不接受任何其他形式。"""
        text = str(url or "").strip()
        if not text:
            return None
        parsed = urllib.parse.urlsplit(text)
        path = parsed.path if not parsed.scheme else (parsed.path if parsed.hostname in {"127.0.0.1", "localhost", "::1"} else "")
        if not path.startswith(SHARED_MEDIA_PREFIX):
            return None
        name = urllib.parse.unquote(path[len(SHARED_MEDIA_PREFIX):])
        if not SHARED_MEDIA_NAME.fullmatch(name):
            return None
        file_id = name.split(".", 1)[0]
        row = self.store.media_object(file_id)
        if not row or not self.store.has_refs(file_id) or row["ext"] != name.split(".", 1)[1]:
            return None
        if row["path"]:
            owner = row["owner_id"]
            if owner in self._disabled_owners:
                return None
            real = os.path.realpath(row["path"])
            if not os.path.isfile(real) or not any(self._under(root, real) for root in self._roots(owner)):
                return None
            return Path(real)
        legacy = self.path_for(file_id, row["ext"])   # 旧版副本
        return legacy if legacy.is_file() else None

    # ---- 放入接收者目录 ----
    def deliver(self, file_id: str, destination: Path | str) -> str:
        """把一个已登记的共享文件放进接收者目录（硬链接优先）。"""
        row = self.store.media_object(file_id)
        if not row:
            raise FileNotFoundError("共享资源不存在")
        source = row["path"] or str(self.path_for(file_id, row["ext"]))
        if not os.path.isfile(source):
            raise FileNotFoundError("共享资源已不存在")
        return link_or_copy(source, destination)

    # ---- 租约与回收 ----
    @contextmanager
    def lease(self, shas: Iterable[str]) -> Iterator[None]:
        held = list(dict.fromkeys(shas))
        with self._lease_lock:
            for sha in held:
                self._leases[sha] += 1
        try:
            yield
        finally:
            with self._lease_lock:
                for sha in held:
                    self._leases[sha] -= 1
                    if self._leases[sha] <= 0:
                        del self._leases[sha]

    def leased(self, sha: str) -> bool:
        with self._lease_lock:
            return self._leases.get(sha, 0) > 0

    def sweep(self, *, grace_ms: int = ORPHAN_GRACE_MS, now: Optional[int] = None) -> dict[str, int]:
        """清理不再被引用的登记。登记只是数据库记录，删除它不会动作者的文件；
        只有旧版共享库内的内容寻址副本才会真正删除文件。"""
        self.store.unreferenced_media()
        current = now if now is not None else now_ms()
        cutoff = current - int(grace_ms)
        removed = freed = 0
        # 旧版共享库内的内容寻址副本占磁盘且不再被读取，孤立后立即回收；引用登记按宽限期清理。
        candidates = {item["sha"]: item for item in self.store.orphans_before(current) if not item.get("path")}
        candidates.update({item["sha"]: item for item in self.store.orphans_before(cutoff)})
        for item in candidates.values():
            sha = item["sha"]
            if self.leased(sha):
                continue
            if not self.store.delete_media_object(sha):
                continue
            removed += 1
            if item.get("path"):
                continue  # 引用型登记：绝不删除作者的文件
            legacy = self.path_for(sha, item["ext"])
            try:
                if legacy.exists():
                    os.chmod(legacy, stat.S_IWRITE | stat.S_IREAD)
                    legacy.unlink()
                    freed += int(item["size"])
            except OSError:
                pass
        return {"removed": removed, "freed_bytes": freed}
