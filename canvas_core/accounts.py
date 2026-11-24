from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import secrets
import shutil
import sqlite3
import threading
import time
import unicodedata
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

from .data_layout import DataLayout
from .secrets import default_secret_protector


ACCOUNT_SESSION_COOKIE = "canvas_account_session"
DESKTOP_ACCOUNT_SESSION_COOKIE = "canvas_desktop_account_session"
MAX_ACCOUNT_CHARS = 4096
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
DESKTOP_COOKIE_TTL_SECONDS = 400 * 24 * 60 * 60
# 鉴权中间件对每个请求（含静态资源和每张缩略图）都要解析会话，逐次开库查询约 1ms，
# 进入画布时数百个请求会排队占满线程池。会话结果在进程内短时缓存；登出、改密码、
# 禁用或改名账号都会在提交后立即失效对应条目，TTL 只兜底其他进程直接改库的情况。
SESSION_CACHE_TTL_SECONDS = 30.0
# 键是不可逆的会话摘要；上限防止伪造 Cookie 或大量过期会话让缓存无界增长。
SESSION_CACHE_MAX_ENTRIES = 1024


def is_account_database_busy(error: sqlite3.OperationalError) -> bool:
    code = getattr(error, "sqlite_errorcode", 0) & 0xFF
    return code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED) or str(error).lower() in {
        "database is locked", "database table is locked",
    }


def now_ms() -> int:
    return int(time.time() * 1000)


def session_hash(token: str) -> str:
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def account_lookup_key(value: str) -> str:
    text = str(value if value is not None else "")
    return unicodedata.normalize("NFKC", text).casefold()


def _is_chinese_character(value: str) -> bool:
    codepoint = ord(value)
    return (
        0x3400 <= codepoint <= 0x4DBF
        or 0x4E00 <= codepoint <= 0x9FFF
        or 0xF900 <= codepoint <= 0xFAFF
        or 0x20000 <= codepoint <= 0x2FA1F
    )


def validate_account(value: str, label: str = "账号") -> str:
    text = unicodedata.normalize("NFKC", str(value if value is not None else ""))
    if not text:
        raise ValueError(f"{label}至少需要 1 个字符")
    if len(text) > MAX_ACCOUNT_CHARS:
        raise ValueError(f"{label}不能超过 {MAX_ACCOUNT_CHARS} 个字符")
    if not all((character.isascii() and character.isalnum()) or _is_chinese_character(character) for character in text):
        raise ValueError(f"{label}只能包含中文、英文字母和数字")
    return text


def validate_password(value: str, label: str = "密码") -> str:
    text = str(value if value is not None else "")
    if not text:
        raise ValueError(f"{label}不能为空")
    return text


def is_loopback_address(value: str) -> bool:
    text = str(value or "").strip().split("%", 1)[0]
    if not text:
        return False
    try:
        address = ipaddress.ip_address(text)
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        return bool(address.is_loopback)
    except ValueError:
        return text.lower() == "localhost"


def _password_hash(password: str, salt: Optional[bytes] = None) -> str:
    salt = salt or secrets.token_bytes(16)
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    salt_text = base64.urlsafe_b64encode(salt).decode("ascii")
    derived_text = base64.urlsafe_b64encode(derived).decode("ascii")
    return f"scrypt$16384$8$1${salt_text}${derived_text}"


def _password_matches(password: str, encoded: str) -> bool:
    try:
        scheme, raw_n, raw_r, raw_p, raw_salt, raw_expected = str(encoded or "").split("$", 5)
        if scheme != "scrypt":
            return False
        salt = base64.urlsafe_b64decode(raw_salt.encode("ascii"))
        expected = base64.urlsafe_b64decode(raw_expected.encode("ascii"))
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(raw_n),
            r=int(raw_r),
            p=int(raw_p),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


@dataclass(frozen=True)
class AccountIdentity:
    account_id: str
    account: str
    role: str
    folder_name: str
    display_name: str = ""
    must_change_password: bool = False
    verified_password_hash: str = field(default="", repr=False, compare=False)

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"

    def public(self) -> dict[str, object]:
        return {
            "account_id": self.account_id,
            "account": self.account,
            "role": self.role,
            "is_admin": self.is_admin,
            "display_name": self.display_name or self.account,
            "must_change_password": self.must_change_password,
        }

    @classmethod
    def from_row(cls, row: sqlite3.Row, *, authenticated: bool = False) -> AccountIdentity:
        return cls(row["id"], row["account"], row["role"], row["folder_name"],
                   row["display_name"] or row["account"], bool(row["must_change_password"]),
                   row["password_hash"] if authenticated else "")


def validate_display_name(value: str) -> str:
    name = "".join(character for character in value if not unicodedata.category(character).startswith("C")).strip()
    if not 1 <= len(name) <= 20:
        raise ValueError("显示名需要 1 到 20 个字符")
    return name


class LoginRateLimiter:
    def __init__(self, attempts: int = 8, window_seconds: int = 60, block_seconds: int = 300) -> None:
        self.attempts = max(1, int(attempts))
        self.window_seconds = max(1, int(window_seconds))
        self.block_seconds = max(1, int(block_seconds))
        self._entries: dict[str, tuple[list[float], float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str) -> None:
        current = time.monotonic()
        with self._lock:
            values, blocked_until = self._entries.get(key, ([], 0.0))
            if current < blocked_until:
                raise PermissionError("登录尝试过多，请稍后再试")
            values = [stamp for stamp in values if current - stamp <= self.window_seconds]
            self._entries[key] = (values, 0.0)

    def fail(self, key: str) -> None:
        current = time.monotonic()
        with self._lock:
            values, blocked_until = self._entries.get(key, ([], 0.0))
            values = [stamp for stamp in values if current - stamp <= self.window_seconds]
            values.append(current)
            if len(values) >= self.attempts:
                blocked_until = current + self.block_seconds
            self._entries[key] = (values, blocked_until)

    def success(self, key: str) -> None:
        with self._lock:
            self._entries.pop(key, None)


class ClosingAccountConnection(sqlite3.Connection):
    def __exit__(self, exc_type, exc_value, traceback):
        try:
            return super().__exit__(exc_type, exc_value, traceback)
        finally:
            self.close()


class AccountStore:
    def __init__(
        self,
        data_root: Path,
        protect: Optional[Callable[[str], bytes]] = None,
        unprotect: Optional[Callable[[bytes], str]] = None,
    ) -> None:
        self.data_root = Path(data_root).expanduser().resolve()
        self.system_root = self.data_root / "system"
        self.accounts_root = self.data_root / "accounts"
        self.database_path = self.system_root / "accounts.db"
        if protect is None or unprotect is None:
            protector = default_secret_protector()
            protect = protector.protect
            unprotect = protector.unprotect
        self._protect = protect
        self._unprotect = unprotect
        self._lock = threading.RLock()
        self.rate_limiter = LoginRateLimiter()
        # 值为 (身份, 缓存截止的 monotonic 秒, 会话 expires_at 毫秒)；按最近使用排序淘汰。
        self._session_cache: OrderedDict[str, tuple[AccountIdentity, float, int]] = OrderedDict()
        self._session_cache_lock = threading.Lock()
        # 任何失效都递增代数；查库期间若发生失效，查库结果不得再写回缓存。
        self._session_cache_generation = 0

    def cached_session(self, token: str) -> Optional[AccountIdentity]:
        """只查进程内缓存，不访问数据库；未命中返回 None，由调用方再走 resolve_session。"""
        if not token:
            return None
        return self._cached_session_identity(session_hash(token))

    def _cached_session_identity(self, digest: str) -> Optional[AccountIdentity]:
        current = time.monotonic()
        with self._session_cache_lock:
            entry = self._session_cache.get(digest)
            if entry is None:
                return None
            identity, deadline, expires_at = entry
            if current >= deadline or (expires_at > 0 and expires_at < now_ms()):
                # 会话自然过期时不能等 TTL 结束，交回数据库路径删除并拒绝。
                self._session_cache.pop(digest, None)
                return None
            self._session_cache.move_to_end(digest)
            return identity

    def _remember_session(self, digest: str, identity: AccountIdentity, expires_at: int, generation: int) -> None:
        with self._session_cache_lock:
            if generation != self._session_cache_generation:
                return
            self._session_cache[digest] = (identity, time.monotonic() + SESSION_CACHE_TTL_SECONDS, int(expires_at))
            self._session_cache.move_to_end(digest)
            while len(self._session_cache) > SESSION_CACHE_MAX_ENTRIES:
                self._session_cache.popitem(last=False)

    def invalidate_session_cache(self, *, token: Optional[str] = None, account_id: Optional[str] = None) -> None:
        """在会话或账号变更提交后调用；两个参数都省略时清空全部缓存。"""
        with self._session_cache_lock:
            self._session_cache_generation += 1
            if token is None and account_id is None:
                self._session_cache.clear()
                return
            if token is not None:
                self._session_cache.pop(session_hash(token), None)
            if account_id is not None:
                target = str(account_id or "")
                for digest in [key for key, entry in self._session_cache.items() if entry[0].account_id == target]:
                    self._session_cache.pop(digest, None)

    def connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(
            str(self.database_path), timeout=5.0, isolation_level=None, factory=ClosingAccountConnection
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA busy_timeout=5000")
        return connection

    def initialize(self) -> None:
        self.system_root.mkdir(parents=True, exist_ok=True)
        self.accounts_root.mkdir(parents=True, exist_ok=True)
        with self._lock, self.connect() as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS accounts (
                    id TEXT PRIMARY KEY,
                    account TEXT NOT NULL UNIQUE,
                    account_key TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    password_encrypted BLOB,
                    folder_name TEXT NOT NULL UNIQUE,
                    disabled INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    last_login_at INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    last_seen_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
                CREATE TABLE IF NOT EXISTS desktop_login (
                    id INTEGER PRIMARY KEY CHECK(id=1),
                    token_hash TEXT NOT NULL,
                    token_encrypted BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_tokens (
                    id TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    token_hash TEXT NOT NULL UNIQUE,
                    prefix TEXT NOT NULL,
                    scopes TEXT NOT NULL,
                    expires_at INTEGER,
                    last_used_at INTEGER,
                    last_used_ip TEXT,
                    revoked_at INTEGER,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agent_tokens_account ON agent_tokens(account_id);
                """
            )
            account_columns = {
                str(row["name"]) for row in connection.execute("PRAGMA table_info(accounts)").fetchall()
            }
            if "account_key" not in account_columns:
                connection.execute("ALTER TABLE accounts ADD COLUMN account_key TEXT NOT NULL DEFAULT ''")
            if "role" not in account_columns:
                connection.execute("ALTER TABLE accounts ADD COLUMN role TEXT NOT NULL DEFAULT 'user'")
                # 旧版管理员是虚拟身份，不能把固定密码产生的会话迁移成新管理员。
                connection.execute("DELETE FROM sessions WHERE role='admin'")
            self._migrate_account_metadata(connection)
            existing_keys: dict[str, str] = {}
            for row in connection.execute("SELECT id,account,account_key FROM accounts ORDER BY created_at,id"):
                key = account_lookup_key(str(row["account"]))
                duplicate_id = existing_keys.get(key)
                if duplicate_id and duplicate_id != str(row["id"]):
                    raise RuntimeError("账号数据库存在仅大小写不同的重复账号，无法完成唯一性迁移")
                existing_keys[key] = str(row["id"])
                if str(row["account_key"] or "") != key:
                    connection.execute("UPDATE accounts SET account_key=? WHERE id=?", (key, row["id"]))
            connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_account_key ON accounts(account_key)")
            connection.execute("DELETE FROM sessions WHERE expires_at>0 AND expires_at<?", (now_ms(),))
            connection.execute("DELETE FROM sessions WHERE account_id NOT IN (SELECT id FROM accounts)")
        # 迁移可能删除旧管理员会话和孤立会话，已缓存的身份一律作废。
        self.invalidate_session_cache()

    @staticmethod
    def _migrate_account_metadata(connection: sqlite3.Connection) -> None:
        columns = {row["name"]: row for row in connection.execute("PRAGMA table_info(accounts)")}
        connection.execute("PRAGMA secure_delete=ON")
        connection.execute("BEGIN IMMEDIATE")
        try:
            encrypted = columns.get("password_encrypted")
            if encrypted is not None and encrypted["notnull"]:
                connection.execute("ALTER TABLE accounts DROP COLUMN password_encrypted")
                encrypted = None
            if encrypted is None:
                connection.execute("ALTER TABLE accounts ADD COLUMN password_encrypted BLOB")
            connection.execute("UPDATE accounts SET password_encrypted=NULL WHERE password_encrypted IS NOT NULL")
            for name, declaration in (
                ("display_name", "TEXT NOT NULL DEFAULT ''"),
                ("deleted_at", "INTEGER"),
                ("quota_json", "TEXT NOT NULL DEFAULT '{}'"),
                ("must_change_password", "INTEGER NOT NULL DEFAULT 0"),
                ("data_purged_at", "INTEGER"),
            ):
                if name not in columns:
                    connection.execute(f"ALTER TABLE accounts ADD COLUMN {name} {declaration}")
            if "display_name" not in columns:
                connection.execute("UPDATE accounts SET display_name=account")
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")

    def has_registered_accounts(self) -> bool:
        with self.connect() as connection:
            return connection.execute("SELECT 1 FROM accounts LIMIT 1").fetchone() is not None

    def needs_setup(self) -> bool:
        with self.connect() as connection:
            return not bool(connection.execute("SELECT 1 FROM accounts WHERE role='admin'").fetchone())

    def account_layout(self, account_id: str) -> DataLayout:
        if account_id == "admin":
            return DataLayout.from_root(self.data_root)
        record = self.account_by_id(account_id)
        if not record:
            raise KeyError("账号不存在")
        return DataLayout.from_root(self.accounts_root / str(record["folder_name"]))

    def register(self, account: str, password: str, *, allow_admin_setup: bool = True,
                 setup_only: bool = False, regular_user: bool = False) -> AccountIdentity:
        clean_account = validate_account(account)
        clean_password = validate_password(password)
        clean_account_key = account_lookup_key(clean_account)
        account_id = uuid.uuid4().hex
        folder_name = account_id
        timestamp = now_ms()
        password_hash = _password_hash(clean_password)
        with self._lock, self.connect() as connection:
            try:
                # 跨进程串行判断与插入，防止两个首次注册同时获得管理员权限。
                connection.execute("BEGIN IMMEDIATE")
                first = not regular_user and not connection.execute("SELECT 1 FROM accounts WHERE role='admin'").fetchone()
                if first and not allow_admin_setup:
                    raise PermissionError("请先在安装软件的本机设置管理员账号")
                if setup_only and not first:
                    raise PermissionError("管理员已经设置")
                role = "admin" if first else "user"
                if first:
                    account_id, folder_name = "admin", ""
                connection.execute(
                    """INSERT INTO accounts(
                           id,account,account_key,password_hash,display_name,folder_name,disabled,created_at,updated_at,last_login_at,role
                       ) VALUES(?,?,?,?,?,?,0,?,?,0,?)""",
                    (
                        account_id,
                        clean_account,
                        clean_account_key,
                        password_hash,
                        clean_account,
                        folder_name,
                        timestamp,
                        timestamp,
                        role,
                    ),
                )
                connection.commit()
            except sqlite3.IntegrityError as exc:
                raise ValueError("账号已存在，请直接登录") from exc
        layout = self.account_layout(account_id)
        layout.ensure()
        return AccountIdentity(account_id, clean_account, role, folder_name, clean_account,
                               verified_password_hash=password_hash)

    def authenticate(self, account: str, password: str, *, record_login: bool = True) -> Optional[AccountIdentity]:
        clean_account = validate_account(account)
        clean_password = validate_password(password)
        clean_account_key = account_lookup_key(clean_account)
        with self.connect() as connection:
            row = connection.execute("SELECT * FROM accounts WHERE account_key=?", (clean_account_key,)).fetchone()
        # 先关闭读连接再执行密码校验，避免并发登录时将长时间持有的读连接升级为写连接。
        if not row or row["deleted_at"] or row["disabled"] or not _password_matches(clean_password, row["password_hash"]):
            return None
        if record_login:
            with self._lock, self.connect() as connection:
                connection.execute(
                    "UPDATE accounts SET last_login_at=? WHERE id=? AND password_hash=? AND disabled=0 AND deleted_at IS NULL",
                    (now_ms(), row["id"], row["password_hash"]),
                )
        return AccountIdentity.from_row(row, authenticated=True)

    def create_session(self, identity: AccountIdentity, ttl_seconds: int = SESSION_TTL_SECONDS, *,
                       persistent: bool = False, record_login: bool = False) -> str:
        token = secrets.token_urlsafe(32)
        timestamp = now_ms()
        expires_at = 0 if persistent else timestamp + max(60, int(ttl_seconds)) * 1000
        with self._lock, self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            account = connection.execute("SELECT * FROM accounts WHERE id=?", (identity.account_id,)).fetchone()
            if (not account or account["disabled"] or account["deleted_at"] or account["role"] != identity.role
                    or (identity.verified_password_hash and account["password_hash"] != identity.verified_password_hash)):
                raise PermissionError("账号身份已变更，请重新登录")
            connection.execute(
                "INSERT INTO sessions(token_hash,account_id,role,created_at,expires_at,last_seen_at) VALUES(?,?,?,?,?,?)",
                (session_hash(token), identity.account_id, identity.role, timestamp, expires_at, timestamp),
            )
            if record_login:
                connection.execute("UPDATE accounts SET last_login_at=? WHERE id=?", (timestamp,identity.account_id))
        return token

    def resolve_session(self, token: str) -> Optional[AccountIdentity]:
        digest = session_hash(token)
        if not token:
            return None
        cached = self._cached_session_identity(digest)
        if cached is not None:
            return cached
        with self._session_cache_lock:
            generation = self._session_cache_generation
        timestamp = now_ms()
        with self.connect() as connection:
            row = connection.execute("SELECT * FROM sessions WHERE token_hash=?", (digest,)).fetchone()
            if not row or (int(row["expires_at"]) > 0 and int(row["expires_at"]) < timestamp):
                if row:
                    connection.execute("DELETE FROM sessions WHERE token_hash=?", (digest,))
                return None
            account = connection.execute("SELECT * FROM accounts WHERE id=?", (row["account_id"],)).fetchone()
            if not account or account["disabled"] or account["deleted_at"]:
                connection.execute("DELETE FROM sessions WHERE token_hash=?", (digest,))
                return None
            identity = AccountIdentity.from_row(account)
            if timestamp - int(row["last_seen_at"] or 0) >= 60_000:
                # 心跳不参与授权判定；不能让并发媒体请求争抢写锁导致有效会话报错。
                connection.execute("PRAGMA busy_timeout=0")
                try:
                    connection.execute(
                        "UPDATE sessions SET last_seen_at=? WHERE token_hash=? AND last_seen_at<?",
                        (timestamp, digest, timestamp - 60_000),
                    )
                except sqlite3.OperationalError as error:
                    if not is_account_database_busy(error):
                        raise
        # 只缓存已确认有效的会话；无效令牌每次仍查库，避免伪造 Cookie 挤占缓存。
        self._remember_session(digest, identity, int(row["expires_at"]), generation)
        return identity

    def logout(self, token: str) -> None:
        with self.connect() as connection:
            connection.execute("DELETE FROM sessions WHERE token_hash=?", (session_hash(token),))
            connection.execute("DELETE FROM desktop_login WHERE token_hash=?", (session_hash(token),))
        # 删除提交后再失效：先失效会让并发请求在删除前把旧会话重新写回缓存。
        self.invalidate_session_cache(token=token)

    def remember_desktop_session(self, token: str) -> None:
        encrypted = self._protect(token)
        with self.connect() as connection:
            connection.execute(
                "INSERT OR REPLACE INTO desktop_login(id,token_hash,token_encrypted) VALUES(1,?,?)",
                (session_hash(token), encrypted),
            )

    def desktop_session(self) -> tuple[str, Optional[AccountIdentity]]:
        with self.connect() as connection:
            row = connection.execute("SELECT token_encrypted FROM desktop_login WHERE id=1").fetchone()
        if not row:
            return "", None
        try:
            token = self._unprotect(bytes(row["token_encrypted"]))
        except (ValueError, OSError, RuntimeError):
            return "", None
        identity = self.resolve_session(token)
        return (token, identity) if identity else ("", None)

    def account_by_id(self, account_id: str) -> Optional[dict[str, object]]:
        with self.connect() as connection:
            row = connection.execute("SELECT * FROM accounts WHERE id=?", (str(account_id or ""),)).fetchone()
        return dict(row) if row else None

    @staticmethod
    def public_account(row) -> dict[str, object]:
        return {
            "id": row["id"], "account": row["account"], "role": row["role"],
            "display_name": row["display_name"] or row["account"],
            "disabled": bool(row["disabled"]), "created_at": row["created_at"],
            "updated_at": row["updated_at"], "last_login_at": row["last_login_at"],
            "folder_name": row["folder_name"], "deleted_at": row["deleted_at"],
            "data_purged_at": row["data_purged_at"],
            "quota": json.loads(row["quota_json"]),
            "must_change_password": bool(row["must_change_password"]),
        }

    def list_accounts(self, *, include_deleted: bool = False) -> list[dict[str, object]]:
        with self.connect() as connection:
            rows = connection.execute(
                "SELECT * FROM accounts WHERE (? OR deleted_at IS NULL) ORDER BY created_at,id",
                (include_deleted,),
            ).fetchall()
        return [self.public_account(row) for row in rows]

    def page_accounts(self, *, query: str, disabled: bool | None, cursor: str, limit: int,
                      include_deleted: bool = False, role: str | None = None) -> tuple[list[dict], str | None]:
        query = account_lookup_key(query.strip())
        sort_key = (0, "")
        with self.connect() as connection:
            if cursor:
                row = connection.execute("SELECT created_at,id FROM accounts WHERE id=?", (cursor,)).fetchone()
                if not row:
                    raise ValueError("账号分页游标无效")
                sort_key = tuple(row)
            rows = connection.execute(
                "SELECT * FROM accounts WHERE (? OR deleted_at IS NULL) AND (? IS NULL OR disabled=?) "
                "AND (? IS NULL OR role=?) "
                "AND (?='' OR instr(account_key,?)>0 OR instr(lower(display_name),?)>0) "
                "AND (created_at,id)>(?,?) ORDER BY created_at,id LIMIT ?",
                (include_deleted, disabled, disabled, role, role, query, query, query, *sort_key, limit + 1),
            ).fetchall()
        return [self.public_account(row) for row in rows[:limit]], rows[limit - 1]["id"] if len(rows) > limit else None

    @staticmethod
    def _revoke_sessions(connection: sqlite3.Connection, account_id: str, *, except_hash: str = "") -> None:
        connection.execute(
            "DELETE FROM desktop_login WHERE token_hash IN "
            "(SELECT token_hash FROM sessions WHERE account_id=? AND token_hash<>?)",
            (account_id, except_hash),
        )
        connection.execute("DELETE FROM sessions WHERE account_id=? AND token_hash<>?", (account_id, except_hash))

    def update_account(
        self,
        account_id: str,
        *,
        account: Optional[str] = None,
        password: Optional[str] = None,
        disabled: Optional[bool] = None,
        display_name: Optional[str] = None,
        role: Optional[str] = None,
        quota: Optional[dict[str, int]] = None,
        temporary_password: bool = False,
    ) -> dict[str, object]:
        updates: list[str] = []
        values: list[object] = []
        if account is not None:
            clean_account = validate_account(account)
            updates.extend(["account=?", "account_key=?"])
            values.extend([clean_account, account_lookup_key(clean_account)])
            if display_name is None:
                updates.append("display_name=CASE WHEN display_name=account THEN ? ELSE display_name END")
                values.append(clean_account)
        if password is not None:
            clean_password = validate_password(password)
            updates.extend(["password_hash=?", "must_change_password=?"])
            values.extend([_password_hash(clean_password), int(temporary_password)])
        if disabled is not None:
            updates.append("disabled=?")
            values.append(1 if disabled else 0)
        if display_name is not None:
            updates.append("display_name=?")
            values.append(validate_display_name(display_name))
        if role is not None:
            if role not in {"user", "admin"}:
                raise ValueError("不支持的账号角色")
            updates.append("role=?")
            values.append(role)
        if quota is not None:
            updates.append("quota_json=?")
            values.append(json.dumps(quota))
        with self._lock, self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT * FROM accounts WHERE id=? AND deleted_at IS NULL", (account_id,)
            ).fetchone()
            if not row:
                raise KeyError("账号不存在")
            if row["role"] == "admin" and (disabled or role == "user"):
                another_admin = connection.execute(
                    "SELECT 1 FROM accounts WHERE id<>? AND role='admin' AND disabled=0 AND deleted_at IS NULL",
                    (account_id,),
                ).fetchone()
                if not another_admin:
                    raise ValueError("不能禁用或降级最后一个管理员")
            if not updates:
                return dict(row)
            try:
                connection.execute(
                    f"UPDATE accounts SET {','.join(updates)},updated_at=? WHERE id=?",
                    (*values, now_ms(), account_id),
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError("账号已存在") from exc
            if password is not None or disabled or (role is not None and role != row["role"]):
                self._revoke_sessions(connection, account_id)
            if disabled or role == "user":
                connection.execute("UPDATE agent_tokens SET revoked_at=? WHERE account_id=? AND revoked_at IS NULL",
                                   (now_ms(),account_id))
        # 改密码/禁用会删除会话；改名或启用不删会话但缓存里的身份字段已过时，统一按账号失效。
        self.invalidate_session_cache(account_id=str(account_id or ""))
        record = self.account_by_id(account_id)
        if not record:
            raise KeyError("账号不存在")
        return record

    def change_password(self, account_id: str, old: str, new: str, token: str) -> None:
        old, new = validate_password(old), validate_password(new)
        if old == new:
            raise ValueError("新密码必须与原密码不同")
        new_hash = _password_hash(new)
        with self._lock, self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT password_hash FROM accounts WHERE id=? AND disabled=0 AND deleted_at IS NULL",
                (account_id,),
            ).fetchone()
            if not row or not _password_matches(old, row["password_hash"]):
                raise PermissionError("原密码错误")
            connection.execute(
                "UPDATE accounts SET password_hash=?,must_change_password=0,updated_at=? WHERE id=?",
                (new_hash, now_ms(), account_id),
            )
            self._revoke_sessions(connection, account_id, except_hash=session_hash(token))
        self.invalidate_session_cache(account_id=account_id)

    def delete_account(self, account_id: str) -> None:
        with self._lock, self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT role,deleted_at FROM accounts WHERE id=?", (account_id,)).fetchone()
            if not row:
                raise KeyError("账号不存在")
            if row["role"] == "admin":
                raise ValueError("不能删除管理员账号")
            if not row["deleted_at"]:
                timestamp = now_ms()
                connection.execute("UPDATE accounts SET deleted_at=?,updated_at=? WHERE id=?",
                                   (timestamp, timestamp, account_id))
            self._revoke_sessions(connection, account_id)
        self.invalidate_session_cache(account_id=account_id)

    def purge_deleted_account_data(self, account_id: str, account_name: str) -> None:
        with self._lock:
            record = self.account_by_id(account_id)
            if not record or not record["deleted_at"]:
                raise KeyError("已删除账号不存在")
            if (record["role"] == "admin" or account_id == "admin" or record["account"] != account_name
                    or now_ms() - record["deleted_at"] < 30 * 86_400_000):
                raise ValueError("账号必须已删除满 30 天并确认原账号名")
            if record["data_purged_at"]:
                return
            folder = record["folder_name"]
            root = self.accounts_root.resolve(strict=True)
            target = root / folder
            if (not folder or Path(folder).name != folder or root != self.accounts_root
                    or target.resolve() != target or target.parent != root
                    or target.is_symlink() or target.is_junction()):
                raise ValueError("账号数据路径不安全")
            if target.exists():
                shutil.rmtree(target)
            with self.connect() as connection:
                connection.execute("UPDATE accounts SET data_purged_at=? WHERE id=?", (now_ms(), account_id))
