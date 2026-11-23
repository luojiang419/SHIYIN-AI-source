from __future__ import annotations

import json
import logging
import math
import sqlite3
import threading
import uuid
from dataclasses import dataclass
from typing import Callable

from ..account_storage import account_scope
from ..accounts import now_ms
from .store import PlatformStore


class JobCancelled(Exception):
    pass


class PermanentJobError(Exception):
    """已知无法重试的任务错误，文案可以提供给用户。"""


@dataclass(frozen=True)
class JobContext:
    queue: JobQueue
    job_id: str
    account_id: str | None
    actor: str

    def check_cancelled(self) -> None:
        job = self.queue.get(self.job_id)
        if not job or job["cancel_requested"]:
            raise JobCancelled()

    def progress(self, fraction: float, text: str = "") -> None:
        if not math.isfinite(fraction) or not 0 <= fraction <= 1:
            raise ValueError("进度必须在 0 到 1 之间")
        self.check_cancelled()
        self.queue.set_progress(self.job_id, fraction, text)


class JobQueue:
    retry_delays = (10, 60, 300)

    def __init__(self, store: PlatformStore, concurrency: int = 3, *, brand_id: str = "default",
                 notify: Callable[[dict], None] | None = None, clock=now_ms) -> None:
        self.store = store
        self.concurrency = concurrency
        self.brand_id = brand_id
        self.notify = notify
        self.clock = clock
        self._handlers = {}
        self._wake = threading.Condition()
        self._workers = []
        self._stopping = False

    def register_handler(self, kind: str, handler: Callable[[JobContext, dict], object]) -> None:
        with self._wake:
            if kind in self._handlers:
                raise ValueError(f"任务处理器已注册：{kind}")
            self._handlers[kind] = handler
            self._wake.notify_all()

    def _emit(self, job) -> None:
        if self.notify and job is not None:
            try:
                self.notify(dict(job))
            except Exception:
                logging.getLogger(__name__).warning("任务状态广播失败，ID=%s", job["id"])

    def enqueue(self, kind: str, payload: dict, actor: str, account_id: str | None = None,
                dedupe_key: str | None = None, *, priority: int = 5, max_attempts: int = 3) -> str:
        if not 1 <= max_attempts <= 10:
            raise ValueError("重试次数超出限制")
        timestamp = self.clock()
        with self.store.write() as db:
            if dedupe_key is not None:
                existing = db.execute(
                    "SELECT id FROM jobs WHERE kind=? AND brand_id=? AND account_id IS ? AND dedupe_key=? "
                    "AND status IN ('queued','running')", (kind, self.brand_id, account_id, dedupe_key),
                ).fetchone()
                if existing is not None:
                    return existing["id"]
            job_id = uuid.uuid4().hex
            job = db.execute(
                "INSERT INTO jobs(id,kind,brand_id,account_id,actor,status,priority,payload_json,max_attempts,"
                "dedupe_key,created_at,available_at) VALUES(?,?,?,?,?,'queued',?,?,?,?,?,?) RETURNING *",
                (job_id, kind, self.brand_id, account_id, actor, priority, json.dumps(payload, ensure_ascii=False),
                 max_attempts, dedupe_key, timestamp, timestamp),
            ).fetchone()
        self._emit(job)
        with self._wake:
            self._wake.notify()
        return job_id

    @staticmethod
    def public(job) -> dict:
        omit = {"payload_json", "result_json", "actor", "dedupe_key"}
        return {key: job[key] for key in job.keys() if key not in omit}

    def get(self, job_id: str) -> dict | None:
        with self.store.read() as db:
            job = db.execute("SELECT * FROM jobs WHERE id=? AND brand_id=?", (job_id, self.brand_id)).fetchone()
        return dict(job) if job is not None else None

    def list(self, *, status: str | None = None, kind: str | None = None, limit: int = 100) -> list[dict]:
        with self.store.read() as db:
            rows = db.execute(
                "SELECT * FROM jobs WHERE brand_id=? AND (? IS NULL OR status=?) AND (? IS NULL OR kind=?) "
                "ORDER BY created_at DESC,id DESC LIMIT ?",
                (self.brand_id, status, status, kind, kind, min(200, max(1, limit))),
            ).fetchall()
        return [self.public(row) for row in rows]

    def backlog(self) -> int:
        with self.store.read() as db:
            return db.execute("SELECT count(*) FROM jobs WHERE brand_id=? AND status='queued'",
                              (self.brand_id,)).fetchone()[0]

    def cancel(self, job_id: str) -> bool:
        with self.store.write() as db:
            job = db.execute(
                "UPDATE jobs SET cancel_requested=1, "
                "finished_at=CASE WHEN status='queued' THEN ? ELSE finished_at END, "
                "status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END "
                "WHERE id=? AND brand_id=? AND status IN ('queued','running') RETURNING *",
                (self.clock(), job_id, self.brand_id),
            ).fetchone()
        self._emit(job)
        return job is not None

    def retry(self, job_id: str) -> bool:
        try:
            with self.store.write() as db:
                job = db.execute(
                    "UPDATE jobs SET status='queued', attempts=0, available_at=?, started_at=NULL, "
                    "finished_at=NULL, progress=0, progress_text=NULL, error=NULL, cancel_requested=0 "
                    "WHERE id=? AND brand_id=? AND status='failed' RETURNING *",
                    (self.clock(), job_id, self.brand_id),
                ).fetchone()
        except sqlite3.IntegrityError:
            return False
        self._emit(job)
        if job is not None:
            with self._wake:
                self._wake.notify()
        return job is not None

    def set_progress(self, job_id: str, fraction: float, text: str) -> None:
        with self.store.write() as db:
            job = db.execute(
                "UPDATE jobs SET progress=?,progress_text=? WHERE id=? AND brand_id=? "
                "AND status='running' AND cancel_requested=0 RETURNING *",
                (fraction, text[:300], job_id, self.brand_id),
            ).fetchone()
        if job is None:
            raise JobCancelled()
        self._emit(job)

    def recover(self) -> None:
        timestamp = self.clock()
        with self.store.write() as db:
            db.execute("UPDATE jobs SET status='cancelled',finished_at=? "
                       "WHERE brand_id=? AND status='running' AND cancel_requested=1", (timestamp, self.brand_id))
            db.execute("UPDATE jobs SET status='queued',available_at=?,started_at=NULL,progress=0,progress_text=NULL,"
                       "attempts=max(0,attempts-1) WHERE brand_id=? AND status='running'", (timestamp, self.brand_id))

    def _claim(self, kinds: tuple[str, ...]):
        if not kinds:
            return None
        now = self.clock()
        placeholders = ",".join("?" for _ in kinds)
        with self.store.write() as db:
            return db.execute(
                "UPDATE jobs SET status='running',started_at=?,attempts=attempts+1,progress=0,progress_text=NULL "
                "WHERE id=(SELECT id FROM jobs WHERE status='queued' AND brand_id=? AND available_at<=? "
                f"AND kind IN ({placeholders}) ORDER BY priority,created_at,id LIMIT 1) RETURNING *",
                (now, self.brand_id, now, *kinds),
            ).fetchone()

    def _finish(self, job, status: str, *, result: str | None = None, error: str | None = None,
                can_retry: bool = False) -> None:
        timestamp = self.clock()
        available_at = timestamp
        if can_retry and job["attempts"] < job["max_attempts"]:
            status = "queued"
            available_at += 1000 * self.retry_delays[min(job["attempts"] - 1, len(self.retry_delays) - 1)]
        with self.store.write() as db:
            final = db.execute(
                "UPDATE jobs SET status=CASE WHEN cancel_requested THEN 'cancelled' ELSE ? END,"
                "result_json=CASE WHEN cancel_requested THEN NULL ELSE ? END,"
                "error=CASE WHEN cancel_requested THEN NULL ELSE ? END,available_at=?,"
                "progress=CASE WHEN ?='succeeded' AND NOT cancel_requested THEN 1 ELSE progress END,"
                "finished_at=CASE WHEN ?='queued' AND NOT cancel_requested THEN NULL ELSE ? END "
                "WHERE id=? AND status='running' RETURNING *",
                (status, result, error, available_at, status, status, timestamp, job["id"]),
            ).fetchone()
        self._emit(final)

    def run_one(self) -> bool:
        with self._wake:
            if self._stopping:
                return False
            handlers = dict(self._handlers)
        job = self._claim(tuple(handlers))
        if job is None:
            return False
        self._emit(job)
        ctx = JobContext(self, job["id"], job["account_id"], job["actor"])
        try:
            with account_scope(job["account_id"] or "admin"):
                ctx.check_cancelled()
                value = handlers[job["kind"]](ctx, json.loads(job["payload_json"]))
                result = json.dumps(value, ensure_ascii=False, allow_nan=False)
        except JobCancelled:
            self._finish(job, "cancelled")
        except PermanentJobError as exc:
            self._finish(job, "failed", error=str(exc)[:300])
        except Exception as exc:
            logging.getLogger(__name__).warning("平台任务失败，ID=%s，异常类型=%s", job["id"], type(exc).__name__)
            self._finish(job, "failed", error="任务处理失败", can_retry=True)
        else:
            self._finish(job, "succeeded", result=result)
        return True

    def _worker(self) -> None:
        while True:
            try:
                if self.run_one():
                    continue
            except Exception as exc:
                logging.getLogger(__name__).warning("任务队列暂不可用：%s", type(exc).__name__)
            with self._wake:
                if self._stopping:
                    return
                self._wake.wait(timeout=1.0 if self._handlers else None)

    def start(self) -> None:
        with self._wake:
            if self._workers:
                return
            self.recover()
            self._stopping = False
            self._workers = [threading.Thread(target=self._worker, name=f"platform-job-{index + 1}", daemon=True)
                             for index in range(self.concurrency)]
            for worker in self._workers:
                worker.start()

    def stop(self) -> None:
        with self._wake:
            self._stopping = True
            self._wake.notify_all()
        for worker in self._workers:
            worker.join(timeout=1)
        self._workers = [worker for worker in self._workers if worker.is_alive()]
