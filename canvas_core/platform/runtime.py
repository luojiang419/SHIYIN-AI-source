from __future__ import annotations

import asyncio
import shutil
from pathlib import Path

from ..accounts import AccountStore
from .audit import AuditLog
from .config import PlatformConfig
from .jobs import JobQueue
from .store import PlatformStore
from .usage import UsageMeter


class PlatformRuntime:
    def __init__(self, config: PlatformConfig, accounts: AccountStore, notify_job) -> None:
        self.config = config
        self.store = PlatformStore(Path(accounts.data_root))
        self.jobs = JobQueue(self.store, config.analysis_concurrency, brand_id=config.brand_id, notify=notify_job)
        self.audit = AuditLog(self.store, brand_id=config.brand_id)
        self.usage = UsageMeter(self.store, accounts, config.default_quotas, brand_id=config.brand_id)
        self.ready = False
        self._maintenance = None

    def _initialize(self) -> None:
        self.store.initialize()
        self.usage.recover()
        self.audit.prune()
        self.jobs.start()
        self.ready = True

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
