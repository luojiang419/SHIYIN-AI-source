import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import pytest
from fastapi import HTTPException

from canvas_core.account_storage import account_scope
from canvas_core.accounts import AccountStore
from canvas_core.platform.audit import AuditLog
from canvas_core.platform.store import PlatformStore
from canvas_core.platform.usage import UsageMeter


@pytest.fixture
def meters(tmp_path):
    accounts = AccountStore(tmp_path)
    accounts.initialize()
    accounts.register("Admin", "pw")
    user = accounts.register("User", "pw")
    store = PlatformStore(tmp_path)
    store.initialize()
    return accounts, user, store, UsageMeter(store, accounts, {"image_daily": 1, "video_daily": 2})


def test_quota_counts_pending_with_parallel_requests_and_failed_calls_are_visible(meters):
    accounts, user, _, meter = meters

    def reserve(_):
        with account_scope(user.account_id):
            try:
                return meter.reserve("image", "provider", "model")
            except HTTPException as exc:
                assert exc.status_code == 429
                return None

    with ThreadPoolExecutor(max_workers=4) as pool:
        ids = [usage_id for usage_id in pool.map(reserve, range(8)) if usage_id]
    assert len(ids) == 1
    meter.finish(ids[0], "failed")
    accounts.update_account(user.account_id, quota={"image_daily": 0})
    assert reserve(None) is None
    with account_scope("admin"):
        for _ in range(2):
            meter.finish(meter.reserve("image", "provider", "model"), "succeeded")
    today = date.today().isoformat()
    summary = meter.summarize(today, today, "account")
    assert {(row["label"], row["status"], row["units"]) for row in summary} == {
        (user.account_id, "failed", 1), ("admin", "succeeded", 2),
    }


def test_nested_video_call_is_charged_once(meters):
    _, user, _, meter = meters

    def metadata():
        return "provider", "model", ""

    @meter.instrument("video", metadata)
    async def inner():
        return "ok"

    @meter.instrument("video", metadata)
    async def outer():
        return await inner()

    with account_scope(user.account_id):
        assert asyncio.run(outer()) == "ok"
    today = date.today().isoformat()
    summary = meter.summarize(today, today, "day", account_id=user.account_id)
    assert summary == [{"label": today, "kind": "video", "status": "succeeded", "units": 1.0, "requests": 1}]


def test_auditing_whitelists_targets_and_prunes_old_rows(meters):
    _, _, store, _ = meters
    audit = AuditLog(store)
    audit.record("account:admin", "POST reset", detail={"account_id": "example", "password": "secret", "token": "secret"})
    audit.record("anonymous", "POST /api/account/login", status=401)
    assert audit.list(action="reset")["items"][0]["detail"] == {"account_id": "example"}
    assert audit.list(limit=1)["items"][0]["status"] == 401
    with store.write() as db:
        db.execute("UPDATE audit_events SET created_at=0 WHERE status=401")
    assert audit.prune() == 1
