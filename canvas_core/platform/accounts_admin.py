from __future__ import annotations

import secrets
import sqlite3
import string
from contextlib import closing
from datetime import date

from fastapi import HTTPException
from pydantic import BaseModel, Field

from ..accounts import AccountStore


class QuotaSettings(BaseModel):
    image_daily: int | None = Field(default=None, ge=0, le=1_000_000)
    video_daily: int | None = Field(default=None, ge=0, le=1_000_000)
    assessment_daily: int | None = Field(default=None, ge=0, le=1_000_000)


class AdminAccounts:
    def __init__(self, accounts: AccountStore, sharing, release_account) -> None:
        self.accounts = accounts
        self.sharing = sharing
        self.release_account = release_account

    def update(self, account_id: str, **changes) -> dict:
        try:
            row = self.accounts.update_account(account_id, **changes)
        except KeyError as exc:
            raise HTTPException(404, "账号不存在") from exc
        except ValueError as exc:
            raise HTTPException(409 if "已存在" in str(exc) else 400, str(exc)) from exc
        sharing = self.sharing()
        if sharing is not None and any(changes.get(key) is not None for key in ("account", "display_name", "disabled")):
            sharing.account_changed(
                account_id,
                name=row["display_name"] or row["account"],
                disabled=bool(row["disabled"]) if changes.get("disabled") is not None else None,
            )
        return self.accounts.public_account(row)

    def reset_password(self, account_id: str) -> str:
        alphabet = string.ascii_letters + string.digits + "-_"
        password = "".join(secrets.choice(alphabet) for _ in range(12))
        self.update(account_id, password=password, temporary_password=True)
        return password

    def delete(self, account_id: str) -> None:
        try:
            self.accounts.delete_account(account_id)
        except KeyError as exc:
            raise HTTPException(404, "账号不存在") from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        sharing = self.sharing()
        if sharing is not None:
            sharing.account_removed(account_id)

    def purge(self, account_id: str, account_name: str) -> None:
        try:
            record = self.accounts.account_by_id(account_id)
            if record and record["deleted_at"]:
                self.release_account(account_id)
            self.accounts.purge_deleted_account_data(account_id, account_name)
        except KeyError as exc:
            raise HTTPException(404, "已删除账号不存在") from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(409, "账号数据正在使用或无法清除") from exc

    def enrich(self, accounts: list[dict], usage) -> None:
        today = date.today().isoformat()
        totals = {}
        for item in usage.summarize(today, today, "account"):
            if item["status"] == "succeeded":
                totals.setdefault(item["label"], {})[item["kind"]] = item["units"]
        for account in accounts:
            account["today_usage"] = totals.get(account["id"], {})
            account["works_count"] = 0
            if account["deleted_at"]:
                continue
            path = self.accounts.account_layout(account["id"]).database_file
            if path.is_file():
                with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                    has_table = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_items'").fetchone()
                    if has_table:
                        account["works_count"] = db.execute("SELECT count(*) FROM work_items WHERE trashed=0").fetchone()[0]
