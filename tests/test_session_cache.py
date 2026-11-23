"""任务331第二批：会话解析的进程内缓存命中与各失效路径。"""
import asyncio
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from canvas_core import accounts as accounts_module
from canvas_core.accounts import AccountStore


class CountingStore(AccountStore):
    """统计 resolve_session 实际查库次数（connect 调用）。"""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.connects = 0

    def connect(self):
        self.connects += 1
        return super().connect()


def make_store(tmp_path: Path) -> CountingStore:
    store = CountingStore(tmp_path)
    store.initialize()
    return store


def resolve_counting(store, token):
    before = store.connects
    identity = store.resolve_session(token)
    return identity, store.connects - before


def test_repeated_resolution_hits_cache_without_database(tmp_path):
    store = make_store(tmp_path)
    identity = store.register("缓存管理员", "pw")
    token = store.create_session(identity)
    first, first_queries = resolve_counting(store, token)
    second, second_queries = resolve_counting(store, token)
    assert first == second == identity
    assert first_queries == 1
    assert second_queries == 0
    assert store.cached_session(token) == identity
    assert store.cached_session("") is None
    assert store.cached_session("forged") is None


def test_invalid_tokens_are_not_cached(tmp_path):
    store = make_store(tmp_path)
    assert store.resolve_session("forged-token") is None
    _identity, queries = resolve_counting(store, "forged-token")
    assert queries == 1
    assert len(store._session_cache) == 0


def test_logout_invalidates_immediately(tmp_path):
    store = make_store(tmp_path)
    token = store.create_session(store.register("登出管理员", "pw"))
    assert store.resolve_session(token)
    store.logout(token)
    assert store.cached_session(token) is None
    assert store.resolve_session(token) is None


@pytest.mark.parametrize("change", ["password", "disabled"])
def test_password_change_and_disable_revoke_cached_sessions(tmp_path, change):
    store = make_store(tmp_path)
    store.register("主管理员", "pw")
    user = store.register("普通用户", "pw")
    token = store.create_session(user)
    other = store.create_session(user)
    assert store.resolve_session(token) and store.resolve_session(other)
    store.update_account(user.account_id, **({"password": "新密码"} if change == "password" else {"disabled": True}))
    assert store.resolve_session(token) is None
    assert store.resolve_session(other) is None


def test_rename_refreshes_cached_identity(tmp_path):
    store = make_store(tmp_path)
    store.register("主管理员", "pw")
    user = store.register("旧名字", "pw")
    token = store.create_session(user)
    assert store.resolve_session(token).account == "旧名字"
    store.update_account(user.account_id, account="新名字")
    assert store.resolve_session(token).account == "新名字"


def test_other_accounts_keep_their_cached_sessions(tmp_path):
    store = make_store(tmp_path)
    admin = store.register("主管理员", "pw")
    user = store.register("普通用户", "pw")
    admin_token = store.create_session(admin)
    assert store.resolve_session(admin_token)
    store.update_account(user.account_id, disabled=True)
    _identity, queries = resolve_counting(store, admin_token)
    assert queries == 0


def test_session_expiry_is_enforced_before_cache_ttl(tmp_path):
    store = make_store(tmp_path)
    token = store.create_session(store.register("过期管理员", "pw"), ttl_seconds=60)
    assert store.resolve_session(token)
    future = accounts_module.now_ms() + 61_000
    with patch.object(accounts_module, "now_ms", return_value=future):
        assert store.cached_session(token) is None
        assert store.resolve_session(token) is None
    with store.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0


def test_cache_ttl_falls_back_to_database(tmp_path):
    store = make_store(tmp_path)
    token = store.create_session(store.register("TTL管理员", "pw"))
    clock = [1000.0]
    with patch.object(accounts_module.time, "monotonic", side_effect=lambda: clock[0]):
        assert store.resolve_session(token)
        clock[0] += accounts_module.SESSION_CACHE_TTL_SECONDS - 1
        assert resolve_counting(store, token)[1] == 0
        clock[0] += 2
        # 其他进程直接删库的会话最迟在 TTL 到期后失效。
        with store.connect() as connection:
            connection.execute("DELETE FROM sessions")
        assert resolve_counting(store, token) == (None, 1)


def test_invalidation_during_database_read_is_not_written_back(tmp_path):
    store = make_store(tmp_path)
    token = store.create_session(store.register("并发管理员", "pw"))
    original_connect = AccountStore.connect

    class RacingConnection:
        def __init__(self, inner):
            self.inner = inner

        def __enter__(self):
            self.inner.__enter__()
            return self

        def __exit__(self, *args):
            return self.inner.__exit__(*args)

        def execute(self, sql, *params):
            result = self.inner.execute(sql, *params)
            if sql.startswith("SELECT * FROM accounts"):
                # 查库期间另一线程登出：本次查询结果不得回填缓存。
                store.invalidate_session_cache(token=token)
            return result

    with patch.object(store, "connect", side_effect=lambda: RacingConnection(original_connect(store))):
        assert store.resolve_session(token)
    assert store.cached_session(token) is None


def test_cache_is_bounded(tmp_path, monkeypatch):
    monkeypatch.setattr(accounts_module, "SESSION_CACHE_MAX_ENTRIES", 3)
    store = make_store(tmp_path)
    identity = store.register("上限管理员", "pw")
    tokens = [store.create_session(identity) for _ in range(5)]
    for token in tokens:
        assert store.resolve_session(token)
    assert len(store._session_cache) == 3
    # 最近使用的保留，最早的被淘汰。
    assert store.cached_session(tokens[0]) is None
    assert store.cached_session(tokens[-1]) == identity


def test_initialize_clears_cache(tmp_path):
    store = make_store(tmp_path)
    token = store.create_session(store.register("迁移管理员", "pw"))
    assert store.resolve_session(token)
    store.initialize()
    assert store.cached_session(token) is None


def test_middleware_reuses_cached_session_and_honours_logout_and_disable(tmp_path):
    import main

    store = make_store(tmp_path)
    admin = store.register("中间件管理员", "pw")
    user = store.register("中间件用户", "pw")
    admin_token = store.create_session(admin)
    user_token = store.create_session(user)

    async def run():
        with patch.object(main, "ACCOUNT_STORE", store):
            transport = httpx.ASGITransport(app=main.app, client=("127.0.0.1", 50131))
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
                client.cookies.set(main.ACCOUNT_SESSION_COOKIE, user_token)
                before = store.connects
                for _ in range(20):
                    assert (await client.get("/api/auth/status")).status_code == 200
                assert store.connects - before == 1, "20 次请求只应查库一次"
                # 管理员禁用账号后，该账号下一次请求立即被拒绝，不等缓存 TTL。
                client.cookies.set(main.ACCOUNT_SESSION_COOKIE, admin_token)
                disabled = await client.put(f"/api/admin/accounts/{user.account_id}", json={"disabled": True})
                assert disabled.status_code == 200, disabled.text
                client.cookies.set(main.ACCOUNT_SESSION_COOKIE, user_token)
                assert (await client.get("/api/auth/status")).status_code == 401
                # 登出后同一 Cookie 立即失效。
                client.cookies.set(main.ACCOUNT_SESSION_COOKIE, admin_token)
                assert (await client.post("/api/account/logout")).status_code == 200
                client.cookies.set(main.ACCOUNT_SESSION_COOKIE, admin_token)
                assert (await client.get("/api/auth/status")).status_code == 401

    asyncio.run(run())
