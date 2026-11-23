from __future__ import annotations

import hmac
import logging
import secrets
import threading
import time
from collections import OrderedDict, deque

from fastapi import HTTPException

from ..accounts import AccountIdentity, AccountStore
from ..media_integrity import atomic_write_bytes


class SetupToken:
    ttl_seconds = 24 * 60 * 60

    def __init__(self, accounts: AccountStore) -> None:
        self.accounts = accounts
        self.path = accounts.system_root / "setup-token.txt"
        self._lock = threading.Lock()

    def _current_token(self) -> str:
        try:
            with self.path.open(encoding="ascii") as handle:
                token = handle.read(128).strip()
                modified_at = self.path.stat().st_mtime
        except (FileNotFoundError, UnicodeDecodeError):
            return ""
        if len(token) != 43 or not 0 <= time.time() - modified_at < self.ttl_seconds:
            return ""
        return token

    def initialize(self) -> None:
        with self._lock:
            if not self.accounts.needs_setup():
                self._clear()
                return
            if not self._current_token():
                atomic_write_bytes(str(self.path), (secrets.token_urlsafe(32) + "\n").encode("ascii"))
            logging.getLogger("uvicorn.error").warning("请从以下文件读取一次性安装令牌：%s", self.path)

    def _clear(self) -> None:
        try:
            self.path.unlink(missing_ok=True)
        except OSError:
            logging.getLogger("uvicorn.error").warning("请删除已失效的安装令牌文件：%s", self.path)

    def create_admin(self, account: str, password: str, *, token: str | None = None) -> AccountIdentity:
        with self._lock:
            if token is not None:
                expected = self._current_token()
                if not expected or not hmac.compare_digest(expected.encode("ascii"), token.encode("utf-8")):
                    raise PermissionError("安装令牌无效或已过期")
            identity = self.accounts.register(account, password, setup_only=True)
            self._clear()
            return identity


class RegistrationLimiter:
    def __init__(self, attempts: int = 10, period: int = 3600) -> None:
        self.attempts = attempts
        self.period = period
        self._clients: OrderedDict[str, deque[float]] = OrderedDict()
        self._lock = threading.Lock()

    def check_and_record(self, address: str) -> None:
        now = time.monotonic()
        cutoff = now - self.period
        with self._lock:
            while self._clients and next(iter(self._clients.values()))[-1] <= cutoff:
                self._clients.popitem(last=False)
            attempts = self._clients.get(address)
            if attempts is None:
                # 达到容量时拒绝新来源，保留已有来源的限速记录。
                if len(self._clients) >= 16_384:
                    raise HTTPException(429, "注册请求过多，请稍后再试")
                attempts = self._clients[address] = deque()
            while attempts and attempts[0] <= cutoff:
                attempts.popleft()
            if len(attempts) >= self.attempts:
                delay = max(1, int(attempts[0] + self.period - now) + 1)
                raise HTTPException(429, "注册请求过多，请稍后再试", headers={"Retry-After": str(delay)})
            attempts.append(now)
            self._clients.move_to_end(address)
