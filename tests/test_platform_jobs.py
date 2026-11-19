from concurrent.futures import ThreadPoolExecutor

import pytest

from canvas_core.account_storage import current_account_id
from canvas_core.platform.jobs import JobQueue
from canvas_core.platform.store import PlatformStore


@pytest.fixture
def store(tmp_path):
    store = PlatformStore(tmp_path)
    store.initialize()
    return store


def test_store_uses_wal_and_migration_is_idempotent(store):
    store.initialize()
    with store.read() as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
        assert db.execute("PRAGMA busy_timeout").fetchone()[0] == 5000
        versions = [row[0] for row in db.execute("SELECT version FROM schema_migrations ORDER BY version")]
        assert versions == sorted({path.name.split("_", 1)[0] for path in store.migrations.glob("*.sql")})


def test_dedupe_and_account_scope(store):
    emitted = []
    queue = JobQueue(store, notify=emitted.append)
    with ThreadPoolExecutor(max_workers=4) as pool:
        ids = set(pool.map(lambda _: queue.enqueue("sample", {}, "account:a", "a", "test"), range(12)))
    assert len(ids) == 1
    job_id = ids.pop()
    other = queue.enqueue("sample", {}, "account:b", "b", "test", priority=10)
    assert other != job_id

    def handle(ctx, payload):
        ctx.progress(0.5, "处理中")
        return {"account": current_account_id()}

    queue.register_handler("sample", handle)
    assert queue.run_one()
    job = queue.get(job_id)
    assert job["status"] == "succeeded"
    assert job["result_json"] == '{"account": "a"}'
    assert job["progress"] == 1
    assert [item["status"] for item in emitted if item["id"] == job_id] == [
        "queued", "running", "running", "succeeded",
    ]
    assert current_account_id() == "admin"
    assert queue.cancel(other)
    assert queue.get(other)["status"] == "cancelled"
    assert not queue.run_one()


def test_retry_backoff_and_recovery_are_persisted(store):
    clock = [100_000]
    queue = JobQueue(store, clock=lambda: clock[0])

    def fail(ctx, payload):
        raise RuntimeError("禁止回显原始上游错误")

    queue.register_handler("sample", fail)
    job_id = queue.enqueue("sample", {}, "account:a", "a", max_attempts=4)
    for delay in [10, 60, 300]:
        assert queue.run_one()
        job = queue.get(job_id)
        assert job["status"] == "queued"
        assert job["available_at"] == clock[0] + delay * 1000
        assert not queue.run_one()
        clock[0] = job["available_at"]
    assert queue.run_one()
    job = queue.get(job_id)
    assert (job["status"], job["attempts"], job["error"]) == ("failed", 4, "任务处理失败")

    recovering = queue.enqueue("sample", {}, "account:a", "a")
    assert queue._claim(("sample",))["id"] == recovering
    restarted = JobQueue(store, clock=lambda: clock[0])
    restarted.recover()
    assert restarted.get(recovering)["status"] == "queued"
    restarted.register_handler("sample", lambda ctx, payload: "ok")
    assert restarted.run_one()
    assert restarted.get(recovering)["status"] == "succeeded"


def test_worker_runs_registered_jobs_and_respects_cancellation(store):
    import threading

    started = threading.Event()
    release = threading.Event()
    finished = threading.Event()

    def on_event(job):
        if job["status"] == "cancelled":
            finished.set()

    def handle(ctx, payload):
        started.set()
        assert release.wait(5)
        ctx.check_cancelled()

    queue = JobQueue(store, concurrency=2, notify=on_event)
    queue.register_handler("sample", handle)
    job_id = queue.enqueue("sample", {}, "account:a", "a")
    queue.start()
    try:
        assert started.wait(5)
        assert queue.cancel(job_id)
        release.set()
        assert finished.wait(5)
    finally:
        release.set()
        queue.stop()
