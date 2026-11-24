from __future__ import annotations

import json

from datetime import date, datetime, time, timedelta
from dataclasses import dataclass
from typing import Annotated, Callable, Literal

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..accounts import AccountIdentity
from .agent_api import include_agent_routes
from .accounts_admin import AdminAccounts, QuotaSettings
from .asset_api import include_asset_routes
from .config import PlatformConfig
from .feedback_api import include_feedback_routes
from .material_api import include_material_routes
from .runtime import PlatformRuntime
from .proxy import ClientConnection
from .setup import RegistrationLimiter
from .surfaces import surface_metadata
from .style_api import include_style_routes
from .showcase import VisibilityKey
from .showcase_api import include_showcase_routes
from .viral_api import include_viral_routes


class PasswordChange(BaseModel):
    old_password: str = Field(min_length=1, max_length=4096)
    new_password: str = Field(min_length=1, max_length=4096)


class ProfileChange(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)


class PurgeAccount(BaseModel):
    confirm: Literal[True]
    account: str = Field(min_length=1, max_length=4096)


class PlatformSettingsChange(BaseModel):
    platform_name: str | None = Field(default=None, min_length=1, max_length=80)
    session_ttl_days: int | None = Field(default=None, ge=1, le=365)
    upload_max_mb: int | None = Field(default=None, ge=1, le=200)
    analysis_concurrency: int | None = Field(default=None, ge=1, le=32)
    analysis_provider_id: str | None = Field(default=None, max_length=100)
    analysis_model: str | None = Field(default=None, max_length=200)
    auto_assessment_surfaces: list[Literal["ecommerce", "canvas", "online", "assistant"]] | None = Field(default=None, max_length=4)
    auto_assessment_daily: int | None = Field(default=None, ge=0, le=10_000)
    showcase_visibility: dict[VisibilityKey,bool] | None = None
    default_quotas: QuotaSettings | None = None


@dataclass(frozen=True)
class PlatformDependencies:
    config: PlatformConfig
    runtime_mode: str
    admin_accounts: AdminAccounts
    identity: Callable[[Request], AccountIdentity]
    require_admin: Callable[[Request], AccountIdentity]
    account_token: Callable[[Request], str]
    platform: PlatformRuntime
    load_personal_assets: Callable
    resolve_asset_url: Callable
    trial_generate_style: Callable
    client_connection: ClientConnection
    agent_works: Callable
    agent_work: Callable
    agent_providers: Callable
    agent_save_provider: Callable
    agent_test_provider: Callable
    material_work: Callable | None = None
    material_provider: Callable | None = None


def register_platform_routes(app: FastAPI, deps: PlatformDependencies) -> None:
    router = APIRouter()
    provider_error_limiter = RegistrationLimiter(attempts=6, period=60)

    def live_platform() -> PlatformRuntime:
        if not deps.config.enabled:
            raise HTTPException(404, "平台功能未开启")
        if not deps.platform.ready:
            raise HTTPException(503, "平台服务正在准备")
        return deps.platform

    def day_range(after: date | None, before: date | None) -> tuple[date, date]:
        end = before or date.today()
        start = after or end - timedelta(days=29)
        if start > end:
            raise HTTPException(400, "开始日期必须早于或等于结束日期")
        return start, end

    @router.get("/api/runtime/capabilities")
    def capabilities(request: Request):
        server = deps.runtime_mode == "server"
        return {
            "runtime_mode": deps.runtime_mode,
            **surface_metadata(request.scope, deps.config.admin_base_url),
            "platform": {"enabled": deps.config.enabled, "showcase": deps.config.enabled,
                         "admin_console": deps.config.enabled},
            "platform_name": deps.config.platform_name if deps.config.enabled else "SHIYIN AI",
            "desktop_updater": not server,
            "quick_save": not server,
            "local_export": not server,
            "local_assets": not server,
            "shared_folders": not server,
            "kling_cli": not server,
            "codex_cli": not server,
            "plugin_bridges": not server,
            "worker_status": not server,
        }

    @router.post("/api/account/password")
    def change_password(payload: PasswordChange, request: Request):
        account_id = deps.identity(request).account_id
        try:
            deps.admin_accounts.accounts.change_password(
                account_id, payload.old_password, payload.new_password, deps.account_token(request)
            )
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True}

    @router.put("/api/account/profile")
    def change_profile(payload: ProfileChange, request: Request):
        account_id = deps.identity(request).account_id
        account = deps.admin_accounts.update(account_id, display_name=payload.display_name)
        return {"display_name": account["display_name"]}

    @router.post("/api/admin/accounts/{account_id}/reset-password")
    def reset_password(account_id: str, request: Request):
        deps.require_admin(request)
        password = deps.admin_accounts.reset_password(account_id)
        return JSONResponse({"temporary_password": password}, headers={"Cache-Control": "no-store"})

    @router.delete("/api/admin/accounts/{account_id}")
    def remove_account(account_id: str, request: Request):
        deps.require_admin(request)
        live_platform()
        deps.admin_accounts.delete(account_id)
        return {"ok": True}

    @router.post("/api/admin/accounts/{account_id}/purge")
    def purge_account(account_id: str, payload: PurgeAccount, request: Request):
        deps.require_admin(request)
        live_platform()
        deps.admin_accounts.purge(account_id, payload.account)
        return {"ok": True}

    @router.get("/api/admin/usage")
    def usage(
        request: Request,
        after: Annotated[date | None, Query(alias="from")] = None,
        before: Annotated[date | None, Query(alias="to")] = None,
        group: Literal["account", "model", "day"] = "account",
    ):
        deps.require_admin(request)
        start, end = day_range(after, before)
        return {"items": live_platform().usage.summarize(start.isoformat(), end.isoformat(), group)}

    @router.get("/api/account/usage")
    def my_usage(request: Request):
        account_id = deps.identity(request).account_id
        today = date.today().isoformat()
        return {"items": live_platform().usage.summarize(today, today, "day", account_id=account_id)}

    @router.get("/api/admin/audit")
    def audit(
        request: Request,
        actor: Annotated[str, Query(max_length=120)] = "",
        action: Annotated[str, Query(max_length=160)] = "",
        after: Annotated[date | None, Query(alias="from")] = None,
        before: Annotated[date | None, Query(alias="to")] = None,
        cursor: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=200)] = 100,
    ):
        start, end = day_range(after, before)
        deps.require_admin(request)
        since = int(datetime.combine(start, time.min).timestamp() * 1000) if after else 0
        until = int(datetime.combine(end + timedelta(days=1), time.min).timestamp() * 1000)
        return live_platform().audit.list(actor=actor, action=action, since=since, until=until, cursor=cursor, limit=limit)

    @router.get("/api/admin/platform/jobs")
    def list_jobs(request: Request, status: Literal["queued", "running", "succeeded", "failed", "cancelled"] | None = None,
                  kind: Annotated[str | None, Query(max_length=80)] = None,
                  limit: Annotated[int, Query(ge=1, le=200)] = 100):
        deps.require_admin(request)
        return {"items": live_platform().jobs.list(status=status, kind=kind, limit=limit)}

    @router.get("/api/platform/jobs/{job_id}")
    def get_job(job_id: str, request: Request):
        identity = deps.identity(request)
        queue = live_platform().jobs
        job = queue.get(job_id)
        if job is None or not (identity.is_admin or identity.account_id == job["account_id"]):
            raise HTTPException(404, "任务不存在")
        result = queue.public(job)
        if job["result_json"]:
            result["result"] = json.loads(job["result_json"])
        return {"job": result}

    @router.post("/api/platform/provider-errors", status_code=202)
    def report_provider_error(request: Request):
        identity = deps.identity(request)
        platform = live_platform()
        provider_error_limiter.check_and_record(identity.account_id)
        platform.audit.record(f"account:{identity.account_id}", "provider_error",
                              actor_name=identity.account, status=503)
        return {"ok": True}

    @router.post("/api/admin/platform/jobs/{job_id}/cancel")
    def cancel_job(job_id: str, request: Request):
        deps.require_admin(request)
        if not live_platform().jobs.cancel(job_id):
            raise HTTPException(409, "任务不存在或已结束")
        return {"ok": True}

    @router.post("/api/admin/platform/jobs/{job_id}/retry")
    def retry_job(job_id: str, request: Request):
        deps.require_admin(request)
        if not live_platform().jobs.retry(job_id):
            raise HTTPException(409, "任务不存在、状态不可重试或已有同类任务")
        return {"ok": True}

    @router.get("/api/admin/platform/overview")
    def overview(request: Request):
        deps.require_admin(request)
        return live_platform().overview()

    @router.get("/api/admin/platform/settings")
    def get_settings(request: Request):
        deps.require_admin(request)
        platform = live_platform()
        return {**platform.config.model_dump(include=set(PlatformSettingsChange.model_fields)),
                "running_concurrency": platform.jobs.concurrency}

    @router.put("/api/admin/platform/settings")
    def change_settings(payload: PlatformSettingsChange, request: Request):
        deps.require_admin(request)
        live_platform().update_settings(payload.model_dump(exclude_none=True))
        return get_settings(request)

    include_asset_routes(router, deps, live_platform)
    include_material_routes(router, deps, live_platform)
    include_style_routes(router, deps, live_platform)
    include_viral_routes(router, deps, live_platform)
    include_feedback_routes(router, deps, live_platform)
    include_showcase_routes(router, deps, live_platform)
    include_agent_routes(router,deps,live_platform,PlatformSettingsChange)
    app.include_router(router)
