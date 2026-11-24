from __future__ import annotations

import asyncio
import shutil
from datetime import date, timedelta
from pathlib import Path
from threading import RLock

from ..accounts import AccountStore, now_ms
from .agent_tokens import AgentTokens
from .assessment import AssessmentService
from .assets import AssetLibrary
from .analysis import AnalysisEngine
from .audit import AuditLog
from .case_import import CaseImporter
from .config import PlatformConfig
from .feedback import FeedbackService
from .jobs import JobQueue
from .showcase import Showcase
from .media import PlatformMedia
from .store import PlatformStore
from .styles import StyleLibrary
from .usage import UsageMeter
from .viral import ViralDatabase


class PlatformRuntime:
    def __init__(self, config: PlatformConfig, accounts: AccountStore, notify_job, asset_specs,
                 *, resolve_analysis, call_analysis, model_traits, resolve_work) -> None:
        self.config = config
        self.accounts = accounts
        self.agent_tokens = AgentTokens(accounts)
        self.store = PlatformStore(Path(accounts.data_root))
        self.jobs = JobQueue(self.store, config.analysis_concurrency, brand_id=config.brand_id,
                             notify=lambda job: self._notify(job, notify_job))
        self.media = PlatformMedia(self.store, config)
        self.assets = AssetLibrary(self.store, self.media, accounts)
        self._asset_specs = asset_specs
        self.audit = AuditLog(self.store, brand_id=config.brand_id)
        self.usage = UsageMeter(self.store, accounts, config.default_quotas, brand_id=config.brand_id)
        self.analysis = AnalysisEngine(self.store, self.usage, resolve=resolve_analysis, call=call_analysis,
                                       brand_id=config.brand_id)
        self.styles = StyleLibrary(self.store, self.media, self.analysis, model_traits=model_traits)
        self.viral = ViralDatabase(self.store, self.media, self.analysis)
        self.case_importer = CaseImporter(self)
        self.assessments = AssessmentService(self, resolve_work)
        self.feedback = FeedbackService(self)
        self.showcase = Showcase(self)
        self.ready = False
        self._maintenance = None
        self._settings_lock = RLock()

    def _initialize(self) -> None:
        self.store.initialize()
        self.styles.initialize_brands()
        specs = self._asset_specs()
        self.assets.seed(specs)
        self.viral.seed([name for _,name in specs])
        with self.store.read() as db:
            pending = [r[0] for r in db.execute("""SELECT usage_id FROM material_runs WHERE result_json IS NULL
                AND usage_id IS NOT NULL AND created_at >= unixepoch()-86400""")]
        self.usage.recover(self.assessments.pending_usage()+pending)
        self.audit.prune()
        self.jobs.start()
        self.ready = True

    def _notify(self, job, publish):
        self.assessments.on_job(job)
        if publish:
            publish(job)

    async def _maintain(self) -> None:
        while True:
            await asyncio.sleep(86400)
            await asyncio.to_thread(self.audit.prune)

    async def start(self) -> None:
        if self.config.enabled:
            await asyncio.to_thread(self._initialize)
            self._maintenance = asyncio.create_task(self._maintain())

    async def stop(self) -> None:
        if not self.ready:
            return
        self.ready = False
        if self._maintenance:
            self._maintenance.cancel()
            await asyncio.gather(self._maintenance, return_exceptions=True)
        await asyncio.to_thread(self.jobs.stop)

    def health(self) -> dict:
        writable = self.ready and self.store.is_writable()
        return {
            "database_writable": writable,
            "queued_jobs": self.jobs.backlog() if writable else None,
            "disk_free_bytes": shutil.disk_usage(self.store.root.parent).free,
        }

    def meter(self, kind: str, metadata):
        def decorate(function):
            if not self.config.enabled:
                return function
            return self.usage.instrument(kind, metadata)(function)
        return decorate

    def update_settings(self, values: dict) -> None:
        with self._settings_lock:
            if "default_quotas" in values:
                values = {**values, "default_quotas": {**self.config.default_quotas, **values["default_quotas"]}}
            candidate = self.config.model_copy(update=values)
            candidate.save(self.accounts.system_root)
            for key, value in values.items():
                setattr(self.config, key, value)
            self.usage.defaults = self.config.default_quotas

    def overview(self) -> dict:
        today = date.today()
        day = today.isoformat()
        weekly_start = (today - timedelta(days=6)).isoformat()
        monthly_start = (today - timedelta(days=29)).isoformat()
        timestamp = now_ms()
        accounts = self.accounts.list_accounts()
        days = self.usage.summarize(monthly_start, day, "day")
        models = self.usage.summarize(weekly_start, day, "model")
        current = {item["kind"]: item["units"] for item in days if item["label"] == day and item["status"] == "succeeded"}
        errors = self.audit.list(action="provider_error", since=timestamp - 86_400_000, limit=10)["items"]
        with self.store.read() as db:
            error_count = db.execute(
                "SELECT count(*) FROM audit_events WHERE brand_id=? AND action='provider_error' AND created_at>=?",
                (self.config.brand_id, timestamp - 86_400_000),
            ).fetchone()[0]
        return {
            "registered_users": len(accounts),
            "active_users_7d": sum(max(item["last_login_at"], item["created_at"]) >= timestamp - 7 * 86_400_000
                                   for item in accounts),
            "today": current,
            "queued_jobs": self.jobs.backlog(),
            "pending_assets": self.assets.pending_count(),
            "provider_errors_24h": error_count,
            "recent_errors": errors,
            "failed_jobs": self.jobs.list(status="failed", limit=10),
            "usage_by_day": days,
            "usage_by_model": models,
        }
