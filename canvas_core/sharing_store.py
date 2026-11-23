"""实例级共享库：data/sharing/sharing.db。

所有账号共用一个后端实例，因此共享目录放在账号库之外。本模块只负责持久化与查询，
不读取任何账号目录；媒体文件见 shared_media.py，快照生成见 sharing_snapshot.py。
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import unicodedata
import uuid
import zlib
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable, Iterator, Optional

SCHEMA_VERSION = 2
STATUS_PUBLISHING = "publishing"
STATUS_ACTIVE = "active"
STATUS_PAUSED = "paused"
STATUS_FAILED = "publishing_failed"
SHARE_STATUSES = {STATUS_PUBLISHING, STATUS_ACTIVE, STATUS_PAUSED, STATUS_FAILED}
MAX_PAGE = 200

SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS shared_projects(
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  owner_key TEXT NOT NULL DEFAULT '',
  owner_disabled INTEGER NOT NULL DEFAULT 0,
  canvas_id TEXT NOT NULL,
  title TEXT NOT NULL,
  cover_url TEXT NOT NULL DEFAULT '',
  node_count INTEGER NOT NULL DEFAULT 0,
  image_count INTEGER NOT NULL DEFAULT 0,
  video_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  source_revision INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL DEFAULT '',
  fork_count INTEGER NOT NULL DEFAULT 0,
  forked_from_json TEXT NOT NULL DEFAULT '',
  skipped_count INTEGER NOT NULL DEFAULT 0,
  search_text TEXT NOT NULL,
  shared_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_error TEXT NOT NULL DEFAULT '',
  UNIQUE(owner_id, canvas_id)
);
CREATE INDEX IF NOT EXISTS idx_sp_list ON shared_projects(status, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sp_owner ON shared_projects(owner_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sp_forks ON shared_projects(status, fork_count DESC, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS shared_project_snapshots(
  share_id TEXT PRIMARY KEY REFERENCES shared_projects(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  payload BLOB NOT NULL,
  resources_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shared_works(
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  owner_disabled INTEGER NOT NULL DEFAULT 0,
  sha TEXT NOT NULL,
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('image','video')),
  name TEXT NOT NULL,
  source_canvas_title TEXT NOT NULL DEFAULT '',
  source_key TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  duration REAL NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  search_text TEXT NOT NULL,
  shared_at INTEGER NOT NULL,
  UNIQUE(owner_id, source_key)
);
CREATE INDEX IF NOT EXISTS idx_sw_list ON shared_works(kind, shared_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sw_owner ON shared_works(owner_id, shared_at DESC);

CREATE TABLE IF NOT EXISTS media_refs(
  sha TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL,
  PRIMARY KEY(sha, ref_type, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_media_refs_ref ON media_refs(ref_type, ref_id);
-- sha 列保存文件 id：新版为账号+路径派生的 32 位 id（path 非空，引用作者原文件，不复制）；
-- 旧版为内容 sha256（path 为空，共享库内的内容寻址副本）。
CREATE TABLE IF NOT EXISTS media_objects(
  sha TEXT PRIMARY KEY, ext TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL,
  width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0, duration REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, orphaned_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS media_fingerprints(
  owner_id TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL,
  sha TEXT NOT NULL, PRIMARY KEY(owner_id, path)
);
CREATE TABLE IF NOT EXISTS fork_records(
  account_id TEXT NOT NULL, share_id TEXT NOT NULL, canvas_id TEXT NOT NULL,
  revision INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(account_id, canvas_id)
);
CREATE INDEX IF NOT EXISTS idx_fork_share ON fork_records(account_id, share_id);
"""

FTS_SCHEMA = """
CREATE VIRTUAL TABLE IF NOT EXISTS shared_projects_fts USING fts5(id UNINDEXED, search_text, tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS shared_projects_fts_ai AFTER INSERT ON shared_projects BEGIN
  INSERT INTO shared_projects_fts(id,search_text) VALUES(new.id,new.search_text);
END;
CREATE TRIGGER IF NOT EXISTS shared_projects_fts_ad AFTER DELETE ON shared_projects BEGIN
  DELETE FROM shared_projects_fts WHERE id=old.id;
END;
CREATE TRIGGER IF NOT EXISTS shared_projects_fts_au AFTER UPDATE OF search_text ON shared_projects BEGIN
  DELETE FROM shared_projects_fts WHERE id=old.id;
  INSERT INTO shared_projects_fts(id,search_text) VALUES(new.id,new.search_text);
END;
"""


def now_ms() -> int:
    return int(time.time() * 1000)


def normalize_text(value: object) -> str:
    """与账号查找规则一致：NFKC + casefold，并折叠空白。"""
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).casefold().split())


def escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def fts_phrase(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def search_text_for(title: object, owner_name: object) -> str:
    return normalize_text(f"{title} {owner_name}")


def clamp_limit(limit: object, default: int = 60) -> int:
    try:
        value = int(limit)
    except (TypeError, ValueError):
        value = default
    return max(1, min(MAX_PAGE, value))


class SharingStore:
    def __init__(self, root: Path | str, *, use_fts: bool = True) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.path = self.root / "sharing.db"
        self._lock = threading.RLock()
        self._connection = sqlite3.connect(str(self.path), timeout=5.0, isolation_level=None, check_same_thread=False)
        self._connection.row_factory = sqlite3.Row
        self._connection.execute("PRAGMA journal_mode=WAL")
        self._connection.execute("PRAGMA foreign_keys=ON")
        self._connection.execute("PRAGMA busy_timeout=5000")
        self._connection.execute("PRAGMA synchronous=NORMAL")
        self.fts_enabled = False
        self._migrate(use_fts)

    # ---- 基础设施 ----
    def close(self) -> None:
        with self._lock:
            try:
                self._connection.close()
            except sqlite3.Error:
                pass

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            connection = self._connection
            connection.execute("BEGIN IMMEDIATE")
            try:
                yield connection
                connection.execute("COMMIT")
            except BaseException:
                connection.execute("ROLLBACK")
                raise

    def _all(self, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._connection.execute(sql, tuple(params)).fetchall()

    def _one(self, sql: str, params: Iterable[Any] = ()) -> Optional[sqlite3.Row]:
        with self._lock:
            return self._connection.execute(sql, tuple(params)).fetchone()

    def _migrate(self, use_fts: bool) -> None:
        with self._lock:
            self._connection.executescript(SCHEMA)
            if use_fts:
                try:
                    self._connection.executescript(FTS_SCHEMA)
                    self.fts_enabled = True
                except sqlite3.Error:
                    self.fts_enabled = False
            if self.fts_enabled:
                self._rebuild_fts_if_needed()
            self._migrate_v2()
            if not self._one("SELECT 1 FROM schema_migrations WHERE version=1"):
                self._connection.execute(
                    "INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)", (1, "initial", now_ms()))

    def _migrate_v2(self) -> None:
        """v2：共享媒体由“复制进共享库”改为“引用作者原文件”。旧共享在下次启动补发时改为引用，旧副本孤立后回收。"""
        columns = {row["name"] for row in self._all("PRAGMA table_info(media_objects)")}
        for name, ddl in (("owner_id", "TEXT NOT NULL DEFAULT ''"), ("path", "TEXT NOT NULL DEFAULT ''"),
                          ("mtime_ns", "INTEGER NOT NULL DEFAULT 0")):
            if name not in columns:
                self._connection.execute(f"ALTER TABLE media_objects ADD COLUMN {name} {ddl}")
        if not self._one("SELECT 1 FROM schema_migrations WHERE version=2"):
            had_legacy = self._one("SELECT 1 FROM media_objects WHERE path='' LIMIT 1") is not None
            if had_legacy:
                self._connection.execute("UPDATE shared_projects SET source_revision=0")
            self._connection.execute(
                "INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)", (2, "reference-media", now_ms()))

    def _rebuild_fts_if_needed(self) -> None:
        projects = self._one("SELECT COUNT(*) AS n FROM shared_projects")["n"]
        indexed = self._one("SELECT COUNT(*) AS n FROM shared_projects_fts")["n"]
        if projects != indexed:
            with self._tx() as connection:
                connection.execute("DELETE FROM shared_projects_fts")
                connection.execute("INSERT INTO shared_projects_fts(id,search_text) SELECT id,search_text FROM shared_projects")

    # ---- 共享项目 ----
    @staticmethod
    def project_row(row: Optional[sqlite3.Row]) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        item = {key: row[key] for key in row.keys() if key not in {"search_text", "owner_key"}}
        item["owner_disabled"] = bool(item.get("owner_disabled"))
        raw = item.pop("forked_from_json", "") or ""
        try:
            item["forked_from"] = json.loads(raw) if raw else None
        except ValueError:
            item["forked_from"] = None
        return item

    def get_share(self, share_id: str) -> Optional[dict[str, Any]]:
        return self.project_row(self._one("SELECT * FROM shared_projects WHERE id=?", (str(share_id or ""),)))

    def find_share(self, owner_id: str, canvas_id: str) -> Optional[dict[str, Any]]:
        return self.project_row(self._one(
            "SELECT * FROM shared_projects WHERE owner_id=? AND canvas_id=?", (owner_id, canvas_id)))

    def share_keys(self) -> dict[tuple[str, str], str]:
        """启动时载入内存集合：{(owner_id, canvas_id): status}。"""
        return {(row["owner_id"], row["canvas_id"]): row["status"]
                for row in self._all("SELECT owner_id,canvas_id,status FROM shared_projects")}

    def count_shares(self, owner_id: str) -> int:
        return int(self._one("SELECT COUNT(*) AS n FROM shared_projects WHERE owner_id=?", (owner_id,))["n"])

    def create_share(self, owner_id: str, owner_name: str, canvas_id: str, title: str,
                     *, owner_disabled: bool = False, forked_from: Optional[dict] = None) -> tuple[dict[str, Any], bool]:
        with self._tx() as connection:
            row = connection.execute(
                "SELECT * FROM shared_projects WHERE owner_id=? AND canvas_id=?", (owner_id, canvas_id)).fetchone()
            if row:
                return self.project_row(row), False
            timestamp = now_ms()
            share_id = uuid.uuid4().hex
            connection.execute(
                """INSERT INTO shared_projects(id,owner_id,owner_name,owner_key,owner_disabled,canvas_id,title,status,
                       forked_from_json,search_text,shared_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                (share_id, owner_id, owner_name, normalize_text(owner_name), int(owner_disabled), canvas_id, title,
                 STATUS_PUBLISHING, json.dumps(forked_from, ensure_ascii=False) if forked_from else "",
                 search_text_for(title, owner_name), timestamp, timestamp),
            )
            row = connection.execute("SELECT * FROM shared_projects WHERE id=?", (share_id,)).fetchone()
        return self.project_row(row), True

    def delete_share(self, share_id: str) -> list[str]:
        """删除共享并返回因此失去全部引用的 sha（已标记孤立）。"""
        with self._tx() as connection:
            shas = [row["sha"] for row in connection.execute(
                "SELECT sha FROM media_refs WHERE ref_type='project' AND ref_id=?", (share_id,))]
            connection.execute("DELETE FROM media_refs WHERE ref_type='project' AND ref_id=?", (share_id,))
            connection.execute("DELETE FROM shared_projects WHERE id=?", (share_id,))
            self._mark_orphans(connection, shas)
        return shas

    def set_status(self, share_id: str, status: str, error: str = "") -> None:
        if status not in SHARE_STATUSES:
            raise ValueError("无效的共享状态")
        with self._tx() as connection:
            connection.execute("UPDATE shared_projects SET status=?,last_error=?,updated_at=? WHERE id=?",
                               (status, str(error or "")[:500], now_ms(), share_id))

    def record_failure(self, share_id: str, error: str) -> None:
        """发布失败：已有快照时保持 active（旧快照继续可读），否则标记失败。"""
        with self._tx() as connection:
            row = connection.execute("SELECT revision,status FROM shared_projects WHERE id=?", (share_id,)).fetchone()
            if not row:
                return
            status = row["status"]
            if int(row["revision"] or 0) == 0 and status in {STATUS_PUBLISHING, STATUS_FAILED}:
                status = STATUS_FAILED
            connection.execute("UPDATE shared_projects SET status=?,last_error=? WHERE id=?",
                               (status, str(error or "")[:500], share_id))

    def set_title(self, share_id: str, title: str) -> bool:
        with self._tx() as connection:
            row = connection.execute("SELECT owner_name,title FROM shared_projects WHERE id=?", (share_id,)).fetchone()
            if not row or row["title"] == title:
                return False
            connection.execute("UPDATE shared_projects SET title=?,search_text=?,updated_at=? WHERE id=?",
                               (title, search_text_for(title, row["owner_name"]), now_ms(), share_id))
        return True

    def set_owner_name(self, owner_id: str, owner_name: str) -> int:
        with self._tx() as connection:
            count = 0
            for row in connection.execute("SELECT id,title FROM shared_projects WHERE owner_id=?", (owner_id,)).fetchall():
                connection.execute(
                    "UPDATE shared_projects SET owner_name=?,owner_key=?,search_text=? WHERE id=?",
                    (owner_name, normalize_text(owner_name), search_text_for(row["title"], owner_name), row["id"]))
                count += 1
            for row in connection.execute("SELECT id,name,source_canvas_title FROM shared_works WHERE owner_id=?", (owner_id,)).fetchall():
                connection.execute(
                    "UPDATE shared_works SET owner_name=?,search_text=? WHERE id=?",
                    (owner_name, normalize_text(f"{row['name']} {row['source_canvas_title']} {owner_name}"), row["id"]))
        return count

    def set_owner_disabled(self, owner_id: str, disabled: bool) -> None:
        with self._tx() as connection:
            connection.execute("UPDATE shared_projects SET owner_disabled=? WHERE owner_id=?", (int(bool(disabled)), owner_id))
            connection.execute("UPDATE shared_works SET owner_disabled=? WHERE owner_id=?", (int(bool(disabled)), owner_id))

    def delete_owner(self, owner_id: str) -> list[str]:
        shas: list[str] = []
        with self._tx() as connection:
            for row in connection.execute("SELECT id FROM shared_projects WHERE owner_id=?", (owner_id,)).fetchall():
                shas += [r["sha"] for r in connection.execute(
                    "SELECT sha FROM media_refs WHERE ref_type='project' AND ref_id=?", (row["id"],))]
                connection.execute("DELETE FROM media_refs WHERE ref_type='project' AND ref_id=?", (row["id"],))
            for row in connection.execute("SELECT id,sha FROM shared_works WHERE owner_id=?", (owner_id,)).fetchall():
                shas.append(row["sha"])
                connection.execute("DELETE FROM media_refs WHERE ref_type='work' AND ref_id=?", (row["id"],))
            connection.execute("DELETE FROM shared_projects WHERE owner_id=?", (owner_id,))
            connection.execute("DELETE FROM shared_works WHERE owner_id=?", (owner_id,))
            connection.execute("DELETE FROM media_fingerprints WHERE owner_id=?", (owner_id,))
            self._mark_orphans(connection, shas)
        return shas

    def commit_snapshot(
        self, share_id: str, *, payload: bytes, resources: list[dict[str, Any]], shas: Iterable[str],
        title: str, cover_url: str, node_count: int, image_count: int, video_count: int,
        content_hash: str, source_revision: int, skipped_count: int = 0,
        forked_from: Optional[dict] = None,
    ) -> int:
        """单事务替换快照、媒体引用和计数；返回新的发布版本号。"""
        shas = list(dict.fromkeys(shas))
        with self._tx() as connection:
            row = connection.execute("SELECT * FROM shared_projects WHERE id=?", (share_id,)).fetchone()
            if not row:
                raise KeyError("共享项目不存在")
            revision = int(row["revision"] or 0) + 1
            timestamp = now_ms()
            old = {r["sha"] for r in connection.execute(
                "SELECT sha FROM media_refs WHERE ref_type='project' AND ref_id=?", (share_id,))}
            connection.execute("DELETE FROM media_refs WHERE ref_type='project' AND ref_id=?", (share_id,))
            for sha in shas:
                connection.execute("INSERT OR IGNORE INTO media_refs(sha,ref_type,ref_id) VALUES(?,?,?)", (sha, "project", share_id))
                connection.execute("UPDATE media_objects SET orphaned_at=0 WHERE sha=?", (sha,))
            connection.execute(
                """INSERT INTO shared_project_snapshots(share_id,revision,payload,resources_json,created_at) VALUES(?,?,?,?,?)
                   ON CONFLICT(share_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,
                       resources_json=excluded.resources_json,created_at=excluded.created_at""",
                (share_id, revision, sqlite3.Binary(payload), json.dumps(resources, ensure_ascii=False, separators=(",", ":")), timestamp),
            )
            status = row["status"]
            if status in {STATUS_PUBLISHING, STATUS_FAILED}:
                status = STATUS_ACTIVE
            connection.execute(
                """UPDATE shared_projects SET title=?,search_text=?,cover_url=?,node_count=?,image_count=?,video_count=?,
                       status=?,revision=?,source_revision=?,content_hash=?,skipped_count=?,updated_at=?,last_error='',
                       forked_from_json=? WHERE id=?""",
                (title, search_text_for(title, row["owner_name"]), cover_url, node_count, image_count, video_count,
                 status, revision, source_revision, content_hash, skipped_count, timestamp,
                 json.dumps(forked_from, ensure_ascii=False) if forked_from else "", share_id),
            )
            self._mark_orphans(connection, old - set(shas))
        return revision

    def touch_source_revision(self, share_id: str, source_revision: int) -> None:
        with self._tx() as connection:
            connection.execute("UPDATE shared_projects SET source_revision=? WHERE id=?", (int(source_revision), share_id))

    def get_snapshot(self, share_id: str) -> Optional[dict[str, Any]]:
        row = self._one("SELECT * FROM shared_project_snapshots WHERE share_id=?", (share_id,))
        if not row:
            return None
        return {"revision": int(row["revision"]), "payload": bytes(row["payload"]),
                "resources": json.loads(row["resources_json"] or "[]"), "created_at": int(row["created_at"])}

    @staticmethod
    def decode_payload(payload: bytes) -> dict[str, Any]:
        return json.loads(zlib.decompress(payload).decode("utf-8"))

    @staticmethod
    def encode_payload(value: dict[str, Any]) -> bytes:
        return zlib.compress(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), 6)

    # ---- 查询 ----
    def _text_filter(self, query: str, conditions: list[str], params: list[Any], source: str = "shared_projects") -> str:
        """返回需要追加的 JOIN 片段；查询归一化后少于 3 个字符用 LIKE。"""
        key = normalize_text(query)
        if not key:
            return ""
        if self.fts_enabled and source == "shared_projects" and len(key) >= 3:
            conditions.append("shared_projects_fts MATCH ?")
            params.append(fts_phrase(key))
            return " JOIN shared_projects_fts ON shared_projects_fts.id=shared_projects.id"
        conditions.append(f"{source}.search_text LIKE ? ESCAPE '\\'")
        params.append(f"%{escape_like(key)}%")
        return ""

    def list_projects(
        self, *, viewer_id: str = "", cursor: str = "", limit: int = 60, owner_id: str = "",
        mine: bool = False, query: str = "", sort: str = "updated", owner_key: str = "",
    ) -> dict[str, Any]:
        limit = clamp_limit(limit)
        conditions: list[str] = []
        params: list[Any] = []
        if mine:
            conditions.append("shared_projects.owner_id=?")
            params.append(viewer_id)
        else:
            conditions.append("shared_projects.status='active' AND shared_projects.owner_disabled=0")
            if owner_id:
                conditions.append("shared_projects.owner_id=?")
                params.append(owner_id)
        if owner_key:
            conditions.append("shared_projects.owner_key=?")
            params.append(normalize_text(owner_key))
        join = self._text_filter(query, conditions, params)
        by_forks = sort == "forks"
        if cursor:
            parts = str(cursor).split("|")
            try:
                if by_forks and len(parts) == 3:
                    conditions.append("(shared_projects.fork_count,shared_projects.updated_at,shared_projects.id)<(?,?,?)")
                    params += [int(parts[0]), int(parts[1]), parts[2]]
                elif not by_forks and len(parts) == 2:
                    conditions.append("(shared_projects.updated_at,shared_projects.id)<(?,?)")
                    params += [int(parts[0]), parts[1]]
            except ValueError:
                pass
        order = ("shared_projects.fork_count DESC,shared_projects.updated_at DESC,shared_projects.id DESC" if by_forks
                 else "shared_projects.updated_at DESC,shared_projects.id DESC")
        sql = (f"SELECT shared_projects.* FROM shared_projects{join} WHERE {' AND '.join(conditions)} "
               f"ORDER BY {order} LIMIT ?")
        rows = self._all(sql, params + [limit + 1])
        has_more = len(rows) > limit
        rows = rows[:limit]
        items = [self.project_row(row) for row in rows]
        next_cursor = ""
        if has_more and rows:
            last = rows[-1]
            next_cursor = (f"{last['fork_count']}|{last['updated_at']}|{last['id']}" if by_forks
                           else f"{last['updated_at']}|{last['id']}")
        return {"items": items, "next_cursor": next_cursor}

    def owner_matches(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        """按共享者名称匹配，返回 {owner_id, owner_name, count}。"""
        key = normalize_text(query)
        if not key:
            return []
        rows = self._all(
            """SELECT owner_id,owner_name,COUNT(*) AS n FROM shared_projects
               WHERE status='active' AND owner_disabled=0 AND owner_key LIKE ? ESCAPE '\\'
               GROUP BY owner_id ORDER BY n DESC,owner_name LIMIT ?""",
            (f"%{escape_like(key)}%", int(limit)))
        return [{"owner_id": r["owner_id"], "owner_name": r["owner_name"], "count": int(r["n"])} for r in rows]

    def owner_exact(self, name: str) -> list[dict[str, Any]]:
        key = normalize_text(name)
        rows = self._all(
            """SELECT owner_id,owner_name,COUNT(*) AS n FROM shared_projects
               WHERE status='active' AND owner_disabled=0 AND owner_key=? GROUP BY owner_id""", (key,))
        return [{"owner_id": r["owner_id"], "owner_name": r["owner_name"], "count": int(r["n"])} for r in rows]

    def project_counts(self) -> dict[str, int]:
        row = self._one("SELECT COUNT(*) AS n FROM shared_projects WHERE status='active' AND owner_disabled=0")
        works = self._one("SELECT COUNT(*) AS n FROM shared_works WHERE owner_disabled=0")
        return {"projects": int(row["n"]), "works": int(works["n"])}

    def mine_index(self, owner_id: str) -> dict[str, dict[str, Any]]:
        return {row["canvas_id"]: {"share_id": row["id"], "status": row["status"], "revision": int(row["revision"]),
                                   "last_error": row["last_error"], "updated_at": int(row["updated_at"])}
                for row in self._all(
                    "SELECT id,canvas_id,status,revision,last_error,updated_at FROM shared_projects WHERE owner_id=?", (owner_id,))}

    def share_revisions(self, share_ids: Iterable[str]) -> dict[str, int]:
        ids = [str(item) for item in share_ids if item]
        if not ids:
            return {}
        marks = ",".join("?" * len(ids))
        return {row["id"]: int(row["revision"]) for row in self._all(
            f"SELECT id,revision FROM shared_projects WHERE id IN ({marks}) AND status='active'", ids)}

    # ---- 共享作品 ----
    @staticmethod
    def work_row(row: Optional[sqlite3.Row]) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        item = {key: row[key] for key in row.keys() if key != "search_text"}
        item["owner_disabled"] = bool(item.get("owner_disabled"))
        return item

    def count_works(self, owner_id: str) -> int:
        return int(self._one("SELECT COUNT(*) AS n FROM shared_works WHERE owner_id=?", (owner_id,))["n"])

    def add_work(self, *, owner_id: str, owner_name: str, sha: str, url: str, kind: str, name: str,
                 source_canvas_title: str, source_key: str, width: int, height: int, duration: float, size: int,
                 owner_disabled: bool = False) -> tuple[dict[str, Any], bool]:
        with self._tx() as connection:
            row = connection.execute("SELECT * FROM shared_works WHERE owner_id=? AND source_key=?",
                                     (owner_id, source_key)).fetchone()
            if row:
                return self.work_row(row), False
            work_id = uuid.uuid4().hex
            connection.execute(
                """INSERT INTO shared_works(id,owner_id,owner_name,owner_disabled,sha,url,kind,name,source_canvas_title,source_key,
                       width,height,duration,size,search_text,shared_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (work_id, owner_id, owner_name, int(owner_disabled), sha, url, kind, name, source_canvas_title, source_key,
                 int(width), int(height), float(duration), int(size),
                 normalize_text(f"{name} {source_canvas_title} {owner_name}"), now_ms()))
            connection.execute("INSERT OR IGNORE INTO media_refs(sha,ref_type,ref_id) VALUES(?,?,?)", (sha, "work", work_id))
            connection.execute("UPDATE media_objects SET orphaned_at=0 WHERE sha=?", (sha,))
            row = connection.execute("SELECT * FROM shared_works WHERE id=?", (work_id,)).fetchone()
        return self.work_row(row), True

    def get_work(self, work_id: str) -> Optional[dict[str, Any]]:
        return self.work_row(self._one("SELECT * FROM shared_works WHERE id=?", (str(work_id or ""),)))

    def delete_work(self, work_id: str) -> Optional[str]:
        with self._tx() as connection:
            row = connection.execute("SELECT sha FROM shared_works WHERE id=?", (work_id,)).fetchone()
            if not row:
                return None
            connection.execute("DELETE FROM media_refs WHERE ref_type='work' AND ref_id=?", (work_id,))
            connection.execute("DELETE FROM shared_works WHERE id=?", (work_id,))
            self._mark_orphans(connection, [row["sha"]])
            return row["sha"]

    def work_keys(self, owner_id: str) -> dict[str, str]:
        return {row["source_key"]: row["id"] for row in self._all(
            "SELECT id,source_key FROM shared_works WHERE owner_id=?", (owner_id,))}

    def list_works(self, *, viewer_id: str = "", kind: str = "", cursor: str = "", limit: int = 80,
                   mine: bool = False, query: str = "") -> dict[str, Any]:
        limit = clamp_limit(limit, 80)
        conditions: list[str] = []
        params: list[Any] = []
        if mine:
            conditions.append("owner_id=?")
            params.append(viewer_id)
        else:
            conditions.append("owner_disabled=0")
        if kind in {"image", "video"}:
            conditions.append("kind=?")
            params.append(kind)
        key = normalize_text(query)
        if key:
            conditions.append("search_text LIKE ? ESCAPE '\\'")
            params.append(f"%{escape_like(key)}%")
        if cursor:
            parts = str(cursor).split("|")
            if len(parts) == 2:
                try:
                    conditions.append("(shared_at,id)<(?,?)")
                    params += [int(parts[0]), parts[1]]
                except ValueError:
                    pass
        where = " AND ".join(conditions) or "1=1"
        rows = self._all(f"SELECT * FROM shared_works WHERE {where} ORDER BY shared_at DESC,id DESC LIMIT ?", params + [limit + 1])
        has_more = len(rows) > limit
        rows = rows[:limit]
        next_cursor = f"{rows[-1]['shared_at']}|{rows[-1]['id']}" if has_more and rows else ""
        return {"items": [self.work_row(row) for row in rows], "next_cursor": next_cursor}

    # ---- 媒体对象 ----
    def media_object(self, sha: str) -> Optional[dict[str, Any]]:
        row = self._one("SELECT * FROM media_objects WHERE sha=?", (sha,))
        return dict(row) if row else None

    def add_media_object(self, *, file_id: str, ext: str, kind: str, size: int, width: int = 0, height: int = 0,
                         duration: float = 0.0, owner_id: str = "", path: str = "", mtime_ns: int = 0) -> None:
        with self._tx() as connection:
            connection.execute(
                """INSERT INTO media_objects(sha,ext,kind,size,width,height,duration,created_at,orphaned_at,owner_id,path,mtime_ns)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sha) DO UPDATE SET
                       ext=excluded.ext,kind=excluded.kind,size=excluded.size,width=excluded.width,height=excluded.height,
                       duration=excluded.duration,owner_id=excluded.owner_id,path=excluded.path,mtime_ns=excluded.mtime_ns,orphaned_at=0""",
                (file_id, ext, kind, int(size), int(width), int(height), float(duration), now_ms(), 0,
                 owner_id, path, int(mtime_ns)))

    def has_refs(self, file_id: str) -> bool:
        return self._one("SELECT 1 FROM media_refs WHERE sha=? LIMIT 1", (file_id,)) is not None

    def disabled_owners(self) -> list[str]:
        rows = self._all("SELECT DISTINCT owner_id FROM shared_projects WHERE owner_disabled=1 "
                         "UNION SELECT DISTINCT owner_id FROM shared_works WHERE owner_disabled=1")
        return [row["owner_id"] for row in rows]

    def fingerprint(self, owner_id: str, path: str, size: int, mtime_ns: int) -> Optional[str]:
        row = self._one("SELECT sha,size,mtime_ns FROM media_fingerprints WHERE owner_id=? AND path=?", (owner_id, path))
        if row and int(row["size"]) == int(size) and int(row["mtime_ns"]) == int(mtime_ns):
            return str(row["sha"])
        return None

    def remember_fingerprint(self, owner_id: str, path: str, size: int, mtime_ns: int, sha: str) -> None:
        with self._tx() as connection:
            connection.execute(
                """INSERT INTO media_fingerprints(owner_id,path,size,mtime_ns,sha) VALUES(?,?,?,?,?)
                   ON CONFLICT(owner_id,path) DO UPDATE SET size=excluded.size,mtime_ns=excluded.mtime_ns,sha=excluded.sha""",
                (owner_id, path, int(size), int(mtime_ns), sha))

    @staticmethod
    def _mark_orphans(connection: sqlite3.Connection, shas: Iterable[str]) -> None:
        timestamp = now_ms()
        for sha in set(shas):
            if not connection.execute("SELECT 1 FROM media_refs WHERE sha=? LIMIT 1", (sha,)).fetchone():
                connection.execute("UPDATE media_objects SET orphaned_at=? WHERE sha=? AND orphaned_at=0", (timestamp, sha))

    def mark_orphans(self, shas: Iterable[str]) -> None:
        with self._tx() as connection:
            self._mark_orphans(connection, shas)

    def unreferenced_media(self) -> list[str]:
        """补标：没有任何引用却未被标记的对象（崩溃或手工清理后的遗留）。"""
        with self._tx() as connection:
            rows = connection.execute(
                """SELECT sha FROM media_objects WHERE orphaned_at=0
                   AND NOT EXISTS(SELECT 1 FROM media_refs r WHERE r.sha=media_objects.sha)""").fetchall()
            self._mark_orphans(connection, [row["sha"] for row in rows])
        return [row["sha"] for row in rows]

    def orphans_before(self, cutoff_ms: int) -> list[dict[str, Any]]:
        return [dict(row) for row in self._all(
            "SELECT * FROM media_objects WHERE orphaned_at>0 AND orphaned_at<=?", (int(cutoff_ms),))]

    def delete_media_object(self, sha: str) -> bool:
        """只在仍无引用时删除登记，避免和并发发布竞争。"""
        with self._tx() as connection:
            if connection.execute("SELECT 1 FROM media_refs WHERE sha=? LIMIT 1", (sha,)).fetchone():
                connection.execute("UPDATE media_objects SET orphaned_at=0 WHERE sha=?", (sha,))
                return False
            connection.execute("DELETE FROM media_fingerprints WHERE sha=?", (sha,))
            connection.execute("DELETE FROM media_objects WHERE sha=?", (sha,))
            return True

    def media_usage(self) -> dict[str, int]:
        row = self._one("SELECT COUNT(*) AS n,COALESCE(SUM(size),0) AS bytes FROM media_objects")
        orphan = self._one("SELECT COUNT(*) AS n,COALESCE(SUM(size),0) AS bytes FROM media_objects WHERE orphaned_at>0")
        return {"objects": int(row["n"]), "bytes": int(row["bytes"]),
                "orphan_objects": int(orphan["n"]), "orphan_bytes": int(orphan["bytes"])}

    # ---- 拉取记录 ----
    def record_fork(self, account_id: str, share_id: str, canvas_id: str, revision: int) -> None:
        with self._tx() as connection:
            connection.execute(
                """INSERT INTO fork_records(account_id,share_id,canvas_id,revision,created_at) VALUES(?,?,?,?,?)
                   ON CONFLICT(account_id,canvas_id) DO UPDATE SET share_id=excluded.share_id,revision=excluded.revision""",
                (account_id, share_id, canvas_id, int(revision), now_ms()))
            connection.execute("UPDATE shared_projects SET fork_count=fork_count+1 WHERE id=?", (share_id,))

    def fork_status(self, account_id: str) -> dict[str, dict[str, Any]]:
        """{副本画布ID: {share_id, revision(拉取时), latest(源项目当前版本，源已取消为 None), owner_name, title}}"""
        rows = self._all(
            """SELECT f.canvas_id,f.share_id,f.revision,p.revision AS latest,p.owner_name,p.title,p.status
               FROM fork_records f LEFT JOIN shared_projects p ON p.id=f.share_id WHERE f.account_id=?""", (account_id,))
        return {row["canvas_id"]: {
            "share_id": row["share_id"], "revision": int(row["revision"]),
            "latest": int(row["latest"]) if row["latest"] is not None and row["status"] == STATUS_ACTIVE else None,
            "owner_name": row["owner_name"] or "", "title": row["title"] or "",
        } for row in rows}

    def forget_fork(self, account_id: str, canvas_id: str) -> None:
        with self._tx() as connection:
            connection.execute("DELETE FROM fork_records WHERE account_id=? AND canvas_id=?", (account_id, canvas_id))
