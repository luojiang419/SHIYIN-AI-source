"""共享业务编排：共享/取消、后台发布器、拉取副本、共享作品、搜索。

与 main.py 的耦合只通过 SharingHost 回调完成，便于脱离整个应用做隔离测试。
保存路径只调用 notify_*：内存集合判断加入队，不做任何 I/O（共享画布被移入回收站除外，仅一次小事务）。
"""
from __future__ import annotations

import collections
import copy
import logging
import os
import threading
import time
import urllib.parse
import uuid
from contextlib import AbstractContextManager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional

from .shared_media import SharedMedia, link_or_copy, media_kind_for_extension, same_volume
from .sharing_snapshot import SnapshotHost, build_snapshot, collect_live, replace_urls
from .sharing_store import (
    SharingStore, STATUS_ACTIVE, STATUS_PAUSED, STATUS_PUBLISHING, normalize_text,
)

LOG = logging.getLogger("shiyin.sharing")

MAX_SHARED_PROJECTS_PER_ACCOUNT = 200
MAX_SHARED_WORKS_PER_ACCOUNT = 5000
DEBOUNCE_SECONDS = 3.0
MAX_WAIT_SECONDS = 20.0
RETRY_DELAYS = (5.0, 30.0, 120.0)
BACKGROUND_FORK_BYTES = 200 * 1024 * 1024
FORK_RATE_LIMIT = 10
FORK_RATE_WINDOW = 60.0


class SharingError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass
class SharingHost:
    """main.py 提供的账号相关能力。凡标注“在作用域内”的回调都由服务在 account_scope 内调用。"""
    account_scope: Callable[[str], AbstractContextManager]
    canvas_record: Callable[[str], Optional[dict[str, Any]]]          # 在作用域内：{revision, deleted_at, title}
    get_canvas: Callable[[str], Optional[dict[str, Any]]]             # 在作用域内：完整画布
    snapshot_host: Callable[[], SnapshotHost]                          # 在作用域内
    receive_dir: Callable[[], Path]                                    # 在作用域内：接收者保存拉取资源的目录
    url_for_path: Callable[[str], Optional[str]]                       # 在作用域内
    save_canvas: Callable[[dict[str, Any]], dict[str, Any]]            # 在作用域内：保存并广播
    resolve_project: Callable[[str], str]                              # 在作用域内：校验项目 ID
    canvas_titles: Callable[[str], set]                                # 在作用域内：项目下已有标题
    broadcast: Callable[[str, str, int], None]
    allowed_roots: Callable[[], list]                                  # 在作用域内：当前账号的媒体根目录
    probe_video: Optional[Callable[[str], tuple[int, int, float]]] = None


class SharingService:
    def __init__(self, root: Path | str, host: SharingHost, *, use_fts: bool = True, debounce: float = DEBOUNCE_SECONDS,
                 max_wait: float = MAX_WAIT_SECONDS, retry_delays: tuple[float, ...] = RETRY_DELAYS,
                 background_fork_bytes: int = BACKGROUND_FORK_BYTES) -> None:
        self.root = Path(root)
        self.host = host
        self.store = SharingStore(self.root, use_fts=use_fts)
        self.media = SharedMedia(self.root, self.store, probe_video=host.probe_video, owner_roots=self._owner_roots)
        self._publish_lock = threading.RLock()
        self._last_sweep = 0.0
        self.debounce = debounce
        self.max_wait = max_wait
        self.retry_delays = retry_delays
        self.background_fork_bytes = background_fork_bytes
        self._cond = threading.Condition()
        self._queue: dict[tuple[str, str], dict[str, float]] = {}
        self._shared: dict[tuple[str, str], str] = dict(self.store.share_keys())
        self._thread: Optional[threading.Thread] = None
        self._stopping = False
        self._publishing: Optional[tuple[str, str]] = None
        self._progress: dict[tuple[str, str], tuple[int, int]] = {}
        self._idle = threading.Event()
        self._idle.set()
        self._fork_lock = threading.Lock()
        self._fork_active: set[str] = set()
        self._fork_times: dict[str, collections.deque] = {}
        self._jobs: dict[str, dict[str, Any]] = {}

    def _owner_roots(self, owner_id: str) -> list:
        with self.host.account_scope(owner_id):
            return list(self.host.allowed_roots())

    # ---- 生命周期 ----
    def start(self) -> None:
        with self._cond:
            if self._thread and self._thread.is_alive():
                return
            self._stopping = False
            self._thread = threading.Thread(target=self._run, name="sharing-publisher", daemon=True)
            self._thread.start()

    def stop(self, timeout: float = 3.0) -> None:
        with self._cond:
            self._stopping = True
            self._cond.notify_all()
        thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout)
        self.store.close()

    def wait_idle(self, timeout: float = 10.0) -> bool:
        """测试与维护使用：队列清空且没有正在发布的任务。"""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._cond:
                if not self._queue and self._publishing is None:
                    return True
            time.sleep(0.01)
        return False

    # ---- 保存路径钩子：只做内存判断与入队 ----
    def is_shared(self, owner_id: str, canvas_id: str) -> bool:
        return (owner_id, canvas_id) in self._shared

    def notify_canvas_saved(self, owner_id: str, canvas_id: str, deleted: bool = False) -> None:
        try:
            status = self._shared.get((owner_id, canvas_id))
            if status is None:
                return
            if deleted:
                if status != STATUS_PAUSED:
                    self._pause(owner_id, canvas_id)
                return
            self.enqueue(owner_id, canvas_id, immediate=(status == STATUS_PAUSED))
        except Exception:  # noqa: BLE001 - 共享失败不得影响画布保存
            LOG.exception("共享保存钩子失败")

    def notify_title(self, owner_id: str, canvas_id: str, title: str) -> None:
        try:
            if (owner_id, canvas_id) not in self._shared:
                return
            share = self.store.find_share(owner_id, canvas_id)
            if share and self.store.set_title(share["id"], str(title or "未命名画布")):
                self.host.broadcast("shared-project", share["id"], int(share["revision"]))
        except Exception:  # noqa: BLE001
            LOG.exception("共享标题同步失败")

    def notify_purged(self, owner_id: str, canvas_id: str) -> None:
        try:
            share = self.store.find_share(owner_id, canvas_id)
            if share:
                self._remove_share(share)
        except Exception:  # noqa: BLE001
            LOG.exception("共享清理失败")

    def _pause(self, owner_id: str, canvas_id: str) -> None:
        share = self.store.find_share(owner_id, canvas_id)
        if share and share["status"] != STATUS_PAUSED:
            self.store.set_status(share["id"], STATUS_PAUSED)
            self._shared[(owner_id, canvas_id)] = STATUS_PAUSED
            self.host.broadcast("shared-project", share["id"], int(share["revision"]))

    def enqueue(self, owner_id: str, canvas_id: str, *, immediate: bool = False) -> None:
        key = (owner_id, canvas_id)
        now = time.monotonic()
        with self._cond:
            entry = self._queue.get(key)
            if entry is None:
                entry = {"first": now, "last": now, "retry_at": 0.0, "attempt": 0}
                self._queue[key] = entry
            entry["last"] = now
            if immediate:
                entry["first"] = now - self.max_wait
                entry["last"] = now - self.debounce
            self._idle.clear()
            self._cond.notify_all()

    def _due(self, entry: dict[str, float]) -> float:
        if entry["retry_at"]:
            return entry["retry_at"]
        return min(entry["last"] + self.debounce, entry["first"] + self.max_wait)

    def _run(self) -> None:
        while True:
            with self._cond:
                while not self._stopping:
                    if not self._queue:
                        self._cond.wait()
                        continue
                    key, entry = min(self._queue.items(), key=lambda item: self._due(item[1]))
                    delay = self._due(entry) - time.monotonic()
                    if delay <= 0:
                        break
                    self._cond.wait(delay)
                if self._stopping:
                    return
                self._queue.pop(key)
                self._publishing = key
            try:
                self._publish_guarded(key, entry)
            finally:
                with self._cond:
                    self._publishing = None
                    if not self._queue:
                        self._idle.set()

    def _publish_guarded(self, key: tuple[str, str], entry: dict[str, float]) -> None:
        try:
            self.publish(*key)
        except Exception as exc:  # noqa: BLE001 - 失败后退避重试，旧快照继续可读
            LOG.warning("共享发布失败 %s: %s", key, exc)
            try:
                share = self.store.find_share(*key)
                if share:
                    self.store.record_failure(share["id"], str(exc))
                    self.host.broadcast("shared-project", share["id"], int(share["revision"]))
            except Exception:  # noqa: BLE001
                LOG.exception("记录共享失败状态出错")
            attempt = int(entry.get("attempt", 0))
            if attempt < len(self.retry_delays) and key in self._shared:
                with self._cond:
                    if key not in self._queue:
                        now = time.monotonic()
                        self._queue[key] = {"first": now, "last": now, "attempt": attempt + 1,
                                            "retry_at": now + self.retry_delays[attempt]}
                        self._idle.clear()
                        self._cond.notify_all()

    # ---- 发布 ----
    def publish(self, owner_id: str, canvas_id: str) -> bool:
        """刷新共享摘要（资源清单、封面、计数）；返回是否产生了新版本。不复制任何文件。"""
        with self._publish_lock:
            return self._publish_locked(owner_id, canvas_id)

    def _refresh_if_stale(self, share: dict[str, Any]) -> dict[str, Any]:
        """读取前保证摘要是最新的：作者保存后立即可见，不必等后台防抖。"""
        try:
            with self.host.account_scope(share["owner_id"]):
                record = self.host.canvas_record(share["canvas_id"])
            if record and not int(record.get("deleted_at") or 0) and int(record.get("revision") or 0) != int(share["source_revision"]):
                self.publish(share["owner_id"], share["canvas_id"])
                return self.store.get_share(share["id"]) or share
        except Exception:  # noqa: BLE001 - 刷新失败时仍返回上一次的摘要
            LOG.exception("读取前刷新共享摘要失败")
        return share

    def _publish_locked(self, owner_id: str, canvas_id: str) -> bool:
        share = self.store.find_share(owner_id, canvas_id)
        if not share:
            return False
        with self.host.account_scope(owner_id):
            record = self.host.canvas_record(canvas_id)
            if record is None:
                self._remove_share(share)
                return False
            if int(record.get("deleted_at") or 0):
                self._pause(owner_id, canvas_id)
                return False
            revision = int(record.get("revision") or 0)
            if share["status"] == STATUS_PAUSED:
                self.store.set_status(share["id"], STATUS_ACTIVE if share["revision"] else STATUS_PUBLISHING)
                self._shared[(owner_id, canvas_id)] = STATUS_ACTIVE if share["revision"] else STATUS_PUBLISHING
                share = self.store.get_share(share["id"]) or share
            if share["revision"] > 0 and int(share["source_revision"]) == revision:
                return False
            canvas = self.host.get_canvas(canvas_id)
            if canvas is None:
                self._remove_share(share)
                return False
            key = (owner_id, canvas_id)
            try:
                snapshot = build_snapshot(
                    canvas, owner_id, self.host.snapshot_host(), self.media,
                    previous_hash=share["content_hash"] if share["revision"] > 0 else "",
                    progress=lambda done, total: self._progress.__setitem__(key, (done, total)))
            finally:
                self._progress.pop(key, None)
        title = str(canvas.get("title") or "未命名画布")[:80]
        if snapshot.unchanged:
            self.store.touch_source_revision(share["id"], revision)
            if self.store.set_title(share["id"], title):
                self.host.broadcast("shared-project", share["id"], int(share["revision"]))
            return False
        wrapper = {"skipped": snapshot.skipped[:50]}
        forked = canvas.get("forked_from") if isinstance(canvas.get("forked_from"), dict) else None
        try:
            new_revision = self.store.commit_snapshot(
                share["id"], payload=self.store.encode_payload(wrapper), resources=snapshot.resources, shas=snapshot.shas,
                title=title, cover_url=snapshot.cover_url, node_count=snapshot.node_count,
                image_count=snapshot.image_count, video_count=snapshot.video_count,
                content_hash=snapshot.content_hash, source_revision=revision, skipped_count=len(snapshot.skipped),
                forked_from=({k: forked.get(k) for k in ("share_id", "owner_id", "owner_name", "revision")} if forked else None),
            )
        except KeyError:
            return False  # 发布期间被取消共享
        self._shared[(owner_id, canvas_id)] = STATUS_ACTIVE
        self.host.broadcast("shared-project", share["id"], new_revision)
        # 旧版内容寻址副本在补发改为引用后变成孤立，及时回收磁盘（节流，每分钟至多一次）。
        if time.monotonic() - self._last_sweep > 60:
            self._last_sweep = time.monotonic()
            try:
                self.media.sweep()
            except Exception:  # noqa: BLE001
                LOG.exception("回收共享库孤立登记失败")
        return True

    def progress_for(self, owner_id: str) -> dict[str, dict[str, int]]:
        """正在发布的画布入库进度：{canvas_id: {done, total}}，供卡片显示“发布中 x/y”。"""
        return {canvas_id: {"done": done, "total": total}
                for (owner, canvas_id), (done, total) in list(self._progress.items()) if owner == owner_id}

    def reconcile(self) -> int:
        """启动后补发：对作者画布 revision 领先于共享快照的项目入队；返回入队数量。"""
        queued = 0
        for (owner_id, canvas_id) in list(self._shared):
            share = self.store.find_share(owner_id, canvas_id)
            if not share:
                continue
            try:
                with self.host.account_scope(owner_id):
                    record = self.host.canvas_record(canvas_id)
            except Exception:  # noqa: BLE001 - 账号目录不可用时跳过
                continue
            if record is None:
                self._remove_share(share)
            elif int(record.get("deleted_at") or 0):
                self._pause(owner_id, canvas_id)
            elif share["revision"] == 0 or int(record.get("revision") or 0) != int(share["source_revision"]) \
                    or share["status"] == STATUS_PAUSED:
                self.enqueue(owner_id, canvas_id)
                queued += 1
        self.store.unreferenced_media()
        return queued

    def sweep(self) -> dict[str, int]:
        return self.media.sweep()

    # ---- 共享/取消 ----
    def _remove_share(self, share: dict[str, Any]) -> None:
        self.store.delete_share(share["id"])
        self._shared.pop((share["owner_id"], share["canvas_id"]), None)
        with self._cond:
            self._queue.pop((share["owner_id"], share["canvas_id"]), None)
        self.host.broadcast("shared-project", share["id"], 0)

    def share_canvas(self, owner_id: str, owner_name: str, canvas_id: str, *, disabled: bool = False) -> tuple[dict[str, Any], bool]:
        with self.host.account_scope(owner_id):
            record = self.host.canvas_record(canvas_id)
            canvas_meta = self.host.get_canvas(canvas_id) if record else None
        if not record or int(record.get("deleted_at") or 0):
            raise SharingError("画布不存在或已在回收站", 404)
        if self.store.count_shares(owner_id) >= MAX_SHARED_PROJECTS_PER_ACCOUNT and not self.store.find_share(owner_id, canvas_id):
            raise SharingError(f"每个账号最多共享 {MAX_SHARED_PROJECTS_PER_ACCOUNT} 个项目，请先取消部分共享", 409)
        forked = (canvas_meta or {}).get("forked_from")
        share, created = self.store.create_share(
            owner_id, owner_name, canvas_id, str(record.get("title") or "未命名画布")[:80],
            owner_disabled=disabled,
            forked_from=({k: forked.get(k) for k in ("share_id", "owner_id", "owner_name", "revision")}
                         if isinstance(forked, dict) else None))
        self._shared[(owner_id, canvas_id)] = share["status"]
        self.enqueue(owner_id, canvas_id, immediate=True)
        self.host.broadcast("shared-project", share["id"], int(share["revision"]))
        return share, created

    def unshare(self, share_id: str, requester_id: str, *, is_admin: bool = False) -> bool:
        share = self.store.get_share(share_id)
        if not share:
            return False
        if share["owner_id"] != requester_id and not is_admin:
            raise SharingError("只有共享者或管理员可以取消共享", 403)
        self._remove_share(share)
        return True

    # ---- 账号事件 ----
    def account_changed(self, account_id: str, *, name: Optional[str] = None, disabled: Optional[bool] = None) -> None:
        try:
            changed = False
            if name is not None and self.store.set_owner_name(account_id, name):
                changed = True
            if disabled is not None:
                self.store.set_owner_disabled(account_id, disabled)
                self.media.set_owner_disabled(account_id, bool(disabled))
                changed = True
            if changed:
                self.host.broadcast("shared-project", "global", 0)
                self.host.broadcast("shared-work", "global", 0)
        except Exception:  # noqa: BLE001
            LOG.exception("共享账号同步失败")

    def account_removed(self, account_id: str) -> None:
        self.store.delete_owner(account_id)
        for key in [key for key in self._shared if key[0] == account_id]:
            self._shared.pop(key, None)
        self.host.broadcast("shared-project", "global", 0)
        self.host.broadcast("shared-work", "global", 0)

    # ---- 浏览 ----
    def project_detail(self, share_id: str, viewer_id: str, *, is_admin: bool = False) -> dict[str, Any]:
        share = self.store.get_share(share_id)
        if not share:
            raise SharingError("共享项目不存在", 404)
        mine = share["owner_id"] == viewer_id
        if not mine and (share["status"] != STATUS_ACTIVE or share["owner_disabled"]) and not is_admin:
            raise SharingError("共享项目不存在", 404)
        if share["status"] in {STATUS_ACTIVE, STATUS_PUBLISHING}:
            share = self._refresh_if_stale(share)
        snapshot = self.store.get_snapshot(share_id)
        if not snapshot:
            raise SharingError("共享项目正在发布，请稍后再试", 409)
        return {"share": share, "resources": snapshot["resources"], "revision": snapshot["revision"],
                "skipped_count": share.get("skipped_count", 0)}

    # ---- 拉取副本 ----
    def _check_fork_allowed(self, account_id: str) -> None:
        now = time.monotonic()
        with self._fork_lock:
            if account_id in self._fork_active:
                raise SharingError("正在拉取另一个共享项目，请稍后再试", 429)
            times = self._fork_times.setdefault(account_id, collections.deque())
            while times and now - times[0] > FORK_RATE_WINDOW:
                times.popleft()
            if len(times) >= FORK_RATE_LIMIT:
                raise SharingError("拉取过于频繁，请稍后再试", 429)

    def _begin_fork(self, account_id: str) -> None:
        self._check_fork_allowed(account_id)
        with self._fork_lock:
            self._fork_active.add(account_id)
            self._fork_times.setdefault(account_id, collections.deque()).append(time.monotonic())

    def _end_fork(self, account_id: str) -> None:
        with self._fork_lock:
            self._fork_active.discard(account_id)

    def _fork_share(self, share_id: str, account_id: str, *, is_admin: bool = False) -> dict[str, Any]:
        share = self.store.get_share(share_id)
        if not share or ((share["status"] != STATUS_ACTIVE or share["owner_disabled"])
                         and share["owner_id"] != account_id and not is_admin):
            raise SharingError("共享项目不存在", 404)
        return self._refresh_if_stale(share)

    def _live_sources(self, share: dict[str, Any]) -> tuple[dict[str, Any], list[tuple[str, str, int]]]:
        """按作者当前保存的画布实时收集资源（此刻最新）。"""
        with self.host.account_scope(share["owner_id"]):
            canvas = self.host.get_canvas(share["canvas_id"])
            if canvas is None or canvas.get("deleted_at"):
                raise SharingError("共享项目不存在", 404)
            return collect_live(canvas, self.host.snapshot_host())

    def fork(self, share_id: str, account_id: str, account_name: str = "", project: str = "", *,
             is_admin: bool = False, allow_background: bool = True,
             progress: Optional[Callable[[float, str], None]] = None) -> dict[str, Any]:
        """拉取到我的画布：资源以硬链接放进接收者目录（同磁盘不占空间），跨磁盘才复制。
        只有需要复制且数据量大时才走后台任务，返回 {"task_id"}；否则返回 {"canvas"}。"""
        share = self._fork_share(share_id, account_id, is_admin=is_admin)
        cleaned, sources = self._live_sources(share)
        with self.host.account_scope(account_id):
            target_dir = self.host.receive_dir()
        copying = bool(sources) and not all(same_volume(path, target_dir) for _url, path, _size in sources[:1])
        total = sum(size for _url, _path, size in sources)
        self._begin_fork(account_id)
        if allow_background and copying and total > self.background_fork_bytes:
            job_id = uuid.uuid4().hex
            self._jobs[job_id] = {"id": job_id, "account_id": account_id, "status": "running", "progress": 0.0,
                                  "message": "正在复制资源", "created_at": time.time()}
            threading.Thread(target=self._fork_job, args=(job_id, share, cleaned, sources, account_id, account_name, project),
                             name="sharing-fork", daemon=True).start()
            return {"task_id": job_id}
        try:
            canvas = self._fork_execute(share, cleaned, sources, account_id, account_name, project, progress)
        finally:
            self._end_fork(account_id)
        return {"canvas": canvas}

    def _fork_job(self, job_id: str, share: dict, cleaned: dict, sources: list, account_id: str,
                  account_name: str, project: str) -> None:
        job = self._jobs[job_id]

        def progress(value: float, message: str) -> None:
            job["progress"], job["message"] = round(value, 3), message
        try:
            job["canvas"] = self._fork_execute(share, cleaned, sources, account_id, account_name, project, progress)
            job.update(status="done", progress=1.0, message="完成")
        except SharingError as exc:
            job.update(status="error", message=exc.message)
        except Exception as exc:  # noqa: BLE001
            LOG.exception("后台拉取失败")
            job.update(status="error", message=str(exc) or "拉取失败")
        finally:
            self._end_fork(account_id)
            threading.Timer(600, lambda: self._jobs.pop(job_id, None)).start()

    def fork_job(self, job_id: str, account_id: str) -> dict[str, Any]:
        job = self._jobs.get(job_id)
        if not job or job["account_id"] != account_id:
            raise SharingError("任务不存在", 404)
        return {key: value for key, value in job.items() if key != "account_id"}

    @staticmethod
    def received_name(owner_id: str, path: str) -> str:
        """接收者目录里的文件名：路径派生的短 id + 原文件名，同一文件重复拉取得到同一个名字。"""
        base = os.path.basename(path)
        stem, ext = os.path.splitext(base)
        safe = "".join(ch if ch.isalnum() or ch in "-_." or ord(ch) > 127 else "_" for ch in stem)[:60] or "file"
        return f"{SharedMedia.file_id(owner_id, path)[:10]}_{safe}{ext.lower()}"

    def _fork_execute(self, share: dict, cleaned: dict, sources: list, account_id: str, account_name: str,
                      project: str, progress: Optional[Callable[[float, str], None]]) -> dict[str, Any]:
        mapping: dict[str, str] = {}
        done_bytes = 0
        total_bytes = max(1, sum(size for _url, _path, size in sources))
        with self.host.account_scope(account_id):
            target_dir = self.host.receive_dir()
            for url, path, size in sources:
                destination = target_dir / self.received_name(share["owner_id"], path)
                try:
                    link_or_copy(path, destination)
                except OSError as exc:
                    raise SharingError("无法放入你的素材目录：" + str(exc), 500) from exc
                local = self.host.url_for_path(str(destination))
                if not local:
                    raise SharingError("无法登记拉取的资源", 500)
                mapping[url] = local
                done_bytes += size
                if progress:
                    progress(min(0.95, done_bytes / total_bytes), "正在放入资源")
            canvas = replace_urls(copy.deepcopy(cleaned), mapping)
            target_project = self.host.resolve_project(project)
            titles = self.host.canvas_titles(target_project)
            base_title = str(canvas.get("title") or share["title"] or "未命名画布")[:80]
            title = base_title
            if title in titles:
                title = f"{base_title[:70]}（副本）"
                counter = 2
                while title in titles:
                    title = f"{base_title[:66]}（副本{counter}）"
                    counter += 1
            timestamp = int(time.time() * 1000)
            canvas.update({
                "id": uuid.uuid4().hex, "title": title, "kind": "classic", "project": target_project,
                "created_at": timestamp, "updated_at": timestamp,
                "forked_from": {"share_id": share["id"], "revision": share["revision"],
                                "owner_id": share["owner_id"], "owner_name": share["owner_name"],
                                "title": share["title"], "forked_at": timestamp},
            })
            canvas.pop("deleted_at", None)
            saved = self.host.save_canvas(canvas)
        self.store.record_fork(account_id, share["id"], saved["id"], share["revision"])
        self.host.broadcast("shared-project", share["id"], int(share["revision"]))
        if progress:
            progress(1.0, "完成")
        return saved

    # ---- 共享作品 ----
    def share_work(self, owner_id: str, owner_name: str, url: str, *, name: str = "",
                   source_canvas_title: str = "", disabled: bool = False) -> tuple[dict[str, Any], bool]:
        with self.host.account_scope(owner_id):
            snapshot_host = self.host.snapshot_host()
            urls = snapshot_host.collect_urls(str(url or "").strip())
            path = snapshot_host.resolve_path(urls[0]) if urls else None
            if not path or not os.path.isfile(path) or not snapshot_host.is_allowed(path):
                raise SharingError("作品文件不存在或不在当前账号目录内", 404)
            source_key = urls[0].split("?", 1)[0]
        existing = self.store.work_keys(owner_id).get(source_key)
        if existing:
            return self.store.get_work(existing), False
        if self.store.count_works(owner_id) >= MAX_SHARED_WORKS_PER_ACCOUNT:
            raise SharingError(f"每个账号最多共享 {MAX_SHARED_WORKS_PER_ACCOUNT} 个作品", 409)
        stored = self.media.register(owner_id, path, probe=True)
        if stored["kind"] not in {"image", "video"}:
            raise SharingError("只能共享图片或视频作品", 415)
        display = str(name or "").strip()[:160] or os.path.splitext(os.path.basename(path))[0]
        work, created = self.store.add_work(
            owner_id=owner_id, owner_name=owner_name, sha=stored["sha"], url=stored["url"], kind=stored["kind"],
            name=display, source_canvas_title=str(source_canvas_title or "")[:80], source_key=source_key,
            width=stored["width"], height=stored["height"], duration=stored["duration"], size=stored["size"],
            owner_disabled=disabled)
        self.host.broadcast("shared-work", work["id"], 0)
        return work, created

    def unshare_work(self, work_id: str, requester_id: str, *, is_admin: bool = False) -> bool:
        work = self.store.get_work(work_id)
        if not work:
            return False
        if work["owner_id"] != requester_id and not is_admin:
            raise SharingError("只有共享者或管理员可以取消共享", 403)
        self.store.delete_work(work_id)
        self.host.broadcast("shared-work", work_id, 0)
        return True

    def import_work(self, work_id: str, account_id: str) -> dict[str, Any]:
        work = self.store.get_work(work_id)
        if not work or (work["owner_disabled"] and work["owner_id"] != account_id):
            raise SharingError("共享作品不存在", 404)
        media = self.store.media_object(work["sha"])
        if not media:
            raise SharingError("共享作品已不存在", 410)
        with self.host.account_scope(account_id):
            stem = "".join(ch if ch.isalnum() or ch in "-_" or ord(ch) > 127 else "_" for ch in work["name"])[:60] or "work"
            destination = self.host.receive_dir() / f"{work['sha'][:10]}_{stem}.{media['ext']}"
            try:
                self.media.deliver(work["sha"], destination)
            except FileNotFoundError as exc:
                raise SharingError("共享作品的原文件已不存在", 410) from exc
            url = self.host.url_for_path(str(destination))
        if not url:
            raise SharingError("无法登记共享作品", 500)
        return {"url": url, "kind": work["kind"], "name": work["name"], "width": work["width"],
                "height": work["height"], "duration": work["duration"]}

    # ---- 搜索 ----
    def search(self, viewer_id: str, query: str, limit: int = 20,
               personal: Optional[Callable[[str, int], list[dict[str, Any]]]] = None) -> dict[str, Any]:
        started = time.perf_counter()
        text = str(query or "").strip()[:80]
        limit = max(1, min(50, int(limit or 20)))
        owners: list[dict[str, Any]] = []
        shared: list[dict[str, Any]] = []
        mine: list[dict[str, Any]] = []
        if text.startswith(("@", "＠")):
            name = text[1:].strip()
            owners = self.store.owner_exact(name) if name else []
            for owner in owners:
                shared += self.store.list_projects(viewer_id=viewer_id, owner_id=owner["owner_id"], limit=limit)["items"]
            shared = shared[:limit]
        elif text:
            if personal:
                mine = personal(text, limit)
            shared = self.store.list_projects(viewer_id=viewer_id, query=text, limit=limit)["items"]
            owners = self.store.owner_matches(text, 5)
        return {"personal": mine, "shared": shared, "owners": owners,
                "took_ms": round((time.perf_counter() - started) * 1000, 2)}


def extension_kind(url: str) -> str:
    return media_kind_for_extension(os.path.splitext(urllib.parse.urlsplit(url).path)[1].lstrip(".").lower())
