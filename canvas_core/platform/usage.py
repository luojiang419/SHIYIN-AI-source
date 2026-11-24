from __future__ import annotations

import asyncio
import datetime
import json
from contextlib import nullcontext
from contextvars import ContextVar
from functools import wraps

from fastapi import HTTPException

from ..account_storage import current_account_id
from ..accounts import AccountStore, now_ms
from ..runtime import RUNTIME_OPTIONS
from .store import PlatformStore


class UsageMeter:
    quota_kinds = ("image", "video", "assessment")

    def __init__(self, store: PlatformStore, accounts: AccountStore, defaults: dict,
                 *, brand_id: str = "default") -> None:
        self.store = store
        self.accounts = accounts
        self.defaults = defaults
        self.brand_id = brand_id
        self._active = ContextVar("platform_active_usage", default=frozenset())

    def _limit(self, account_id: str, kind: str) -> int | None:
        if kind not in self.quota_kinds or (RUNTIME_OPTIONS.local_management and account_id == 'admin'):
            return None
        account = self.accounts.account_by_id(account_id)
        if not account or account["disabled"] or account["deleted_at"]:
            raise HTTPException(403, "账号不可用")
        if account["role"] == "admin":
            return None
        key = f"{kind}_daily"
        return json.loads(account["quota_json"]).get(key, self.defaults.get(key))

    def _check(self, db, account_id: str, day: str, kind: str, limit: int | None, units: float) -> None:
        if limit is None:
            return
        total = db.execute(
            "SELECT coalesce(sum(units),0) FROM usage_events WHERE brand_id=? AND account_id=? "
            "AND day=? AND kind=? AND status IN ('pending','succeeded')",
            (self.brand_id, account_id, day, kind),
        ).fetchone()[0]
        if total + units > limit:
            raise HTTPException(429, "今日生成额度已用完，请联系管理员")

    def check(self, kind: str, units: float = 1) -> None:
        account_id = current_account_id()
        limit = self._limit(account_id, kind)
        if limit is not None:
            with self.store.read() as db:
                self._check(db, account_id, datetime.date.today().isoformat(), kind, limit, units)

    def reserve(self, kind: str, provider_id: str = "", model: str = "", units: float = 1,
                ref: str = "", *, connection=None) -> int:
        account_id = current_account_id()
        limit = self._limit(account_id, kind)
        day = datetime.date.today().isoformat()
        with (self.store.write() if connection is None else nullcontext(connection)) as db:
            self._check(db, account_id, day, kind, limit, units)
            return db.execute(
                "INSERT INTO usage_events(brand_id,account_id,kind,provider_id,model,units,status,ref,created_at,day) "
                "VALUES(?,?,?,?,?,?,'pending',?,?,?)",
                (self.brand_id, account_id, kind, provider_id[:120], model[:200], units, ref[:200], now_ms(), day),
            ).lastrowid

    def finish(self, usage_id: int, status: str) -> None:
        if status not in {"failed", "succeeded"}:
            raise ValueError("用量状态无效")
        with self.store.write() as db:
            db.execute("UPDATE usage_events SET status=? WHERE brand_id=? AND id=? AND status='pending'",
                       (status, self.brand_id, usage_id))

    def record(self, kind: str, provider_id: str, model: str, units: float, status: str, ref: str = "") -> None:
        if status not in {"failed", "succeeded"}:
            raise ValueError("用量状态无效")
        with self.store.write() as db:
            db.execute(
                "INSERT INTO usage_events(brand_id,account_id,kind,provider_id,model,units,status,ref,created_at,day) "
                "VALUES(?,?,?,?,?,?,?,?,?,?)",
                (self.brand_id, current_account_id(), kind, provider_id[:120], model[:200], units, status,
                 ref[:200], now_ms(), datetime.date.today().isoformat()),
            )

    def recover(self, keep: list[int] | None = None) -> None:
        with self.store.write() as db:
            db.execute("UPDATE usage_events SET status='failed' WHERE brand_id=? AND status='pending' "
                       "AND id NOT IN (SELECT value FROM json_each(?))",
                       (self.brand_id,json.dumps(keep or [])))

    def summarize(self, start: str, end: str, group: str, *, account_id: str | None = None) -> list[dict]:
        column = {"account": "account_id", "model": "model", "day": "day"}[group]
        with self.store.read() as db:
            rows = db.execute(
                f"SELECT {column} AS label,kind,status,sum(units) AS units,count(*) AS requests "
                "FROM usage_events WHERE brand_id=? AND day BETWEEN ? AND ? AND (? IS NULL OR account_id=?) "
                f"GROUP BY {column},kind,status ORDER BY {column},kind,status",
                (self.brand_id, start, end, account_id, account_id),
            ).fetchall()
        return [dict(row) for row in rows]

    def instrument(self, kind: str, metadata):
        def decorate(function):
            @wraps(function)
            async def measured(*args, **kwargs):
                key = (current_account_id(), kind)
                active = self._active.get()
                if key in active:
                    return await function(*args, **kwargs)
                provider, model, ref = metadata(*args, **kwargs)
                usage_id = await asyncio.to_thread(self.reserve, kind, provider, model, 1, ref)
                scope = self._active.set(active | {key})
                status = "failed"
                try:
                    result = await function(*args, **kwargs)
                    status = "succeeded"
                    return result
                finally:
                    self._active.reset(scope)
                    await asyncio.to_thread(self.finish, usage_id, status)
            return measured
        return decorate
