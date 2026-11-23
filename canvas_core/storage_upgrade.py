"""旧数据库升级到当前存储方案（内联图片转文件、画布日志拆表、空间整理）。

两个阶段，均可中断、可重跑，任何一步失败都保留原数据：

1. 在线迁移（启动维护步骤 ``storage_upgrade``）：先用 SQLite 备份接口生成完整备份并校验，
   再分批迁移。每行写入前核对语义不变，写入用比较替换，用户同时修改的行不会被覆盖。
2. 空间整理（下次启动、开始服务前）：只在新版宿主声明会等待心跳时执行 ``VACUUM``，
   每个库最多尝试两次，磁盘空间不足时顺延。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

STORAGE_UPGRADE_SETTING = "storage_upgrade_v1"
STORAGE_UPGRADE_MAX_ATTEMPTS = 3
COMPACTION_MAX_ATTEMPTS = 2
# 发现候选库只是可选检查，不能为被占用的账号库阻塞整个桌面启动。
COMPACTION_PROBE_TIMEOUT_SECONDS = 0.1
COMPACTION_MIN_FREE_BYTES = 32 * 1024 * 1024
COMPACTION_MIN_FREE_RATIO = 0.15
DISK_RESERVE_BYTES = 256 * 1024 * 1024
STARTUP_MAINTENANCE_ENV = "SHIYIN_HOST_STARTUP_MAINTENANCE"
BUSINESS_TABLES = ("canvases", "canvas_logs", "tasks", "generation_history", "work_items",
                   "local_asset_items", "conversations")
INLINE_COLUMNS = (("tasks", "payload_json"), ("generation_history", "payload_json"),
                  ("work_items", "references_json"), ("work_items", "source_url"),
                  ("canvases", "payload_json"), ("canvas_logs", "payload_json"),
                  ("task_summaries", "summary_json"))


def _now_ms() -> int:
    return int(time.time() * 1000)


def _database_bytes(path: Path) -> int:
    return sum(p.stat().st_size for p in (path, Path(f"{path}-wal")) if p.exists())


def business_counts(connection: sqlite3.Connection) -> dict[str, int]:
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    return {table: int(connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
            for table in BUSINESS_TABLES if table in tables}


def pending_work(connection: sqlite3.Connection) -> dict[str, int]:
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    inline = 0
    for table, column in INLINE_COLUMNS:
        if table in tables:
            inline += int(connection.execute(
                f"SELECT COUNT(*) FROM {table} WHERE instr(lower({column}),'data:image/')>0").fetchone()[0])
    unsplit = 0
    if "canvases" in tables:
        # 只统计顶层仍带 logs 的画布；节点里同名字段不算。
        for (payload,) in connection.execute(
                "SELECT payload_json FROM canvases WHERE logs_split=0 AND instr(payload_json,'\"logs\"')>0"):
            try:
                value = json.loads(payload)
            except ValueError:
                continue
            if isinstance(value, dict) and "logs" in value:
                unsplit += 1
    return {"inline_rows": inline, "unsplit_canvases": unsplit}


def compaction_worthwhile(connection: sqlite3.Connection) -> bool:
    page_size = int(connection.execute("PRAGMA page_size").fetchone()[0])
    pages = int(connection.execute("PRAGMA page_count").fetchone()[0])
    free = int(connection.execute("PRAGMA freelist_count").fetchone()[0]) * page_size
    return free >= COMPACTION_MIN_FREE_BYTES and free >= COMPACTION_MIN_FREE_RATIO * pages * page_size


def backup_database(source: Path, target: Path) -> dict[str, Any]:
    """在线一致性备份；WAL 模式下备份期间不阻塞写入。完成并校验后才改为正式文件名。"""
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(target.name + ".partial")
    if partial.exists():
        partial.unlink()
    src = sqlite3.connect(str(source), timeout=30)
    dst = sqlite3.connect(str(partial))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    check = sqlite3.connect(str(partial))
    try:
        integrity = check.execute("PRAGMA quick_check").fetchone()[0]
        counts = business_counts(check)
    finally:
        check.close()
    if integrity != "ok":
        partial.unlink(missing_ok=True)
        raise RuntimeError(f"备份校验失败：{integrity}")
    os.replace(partial, target)
    return {"path": str(target), "bytes": target.stat().st_size, "counts": counts}


def _verify_persisted_media(database) -> list[str]:
    directory = database._persisted_inline_path("/assets/input/persisted-inline/x").parent
    bad = []
    if directory.is_dir():
        for item in directory.iterdir():
            if item.is_file() and not item.is_symlink() and item.suffix != ".tmp":
                if hashlib.sha256(item.read_bytes()).hexdigest() != item.stem:
                    bad.append(item.name)
    return bad


def upgrade_database(database, backup_root: Path, label: str, app_version: str = "") -> dict[str, Any]:
    """把一个账号库迁移到当前存储方案；完成后不再重复执行。"""
    previous = database.get_setting(STORAGE_UPGRADE_SETTING, {}).get("value") or {}
    if previous.get("done"):
        return {**previous, "skipped": True}
    attempts = int(previous.get("attempts") or 0)
    if attempts >= STORAGE_UPGRADE_MAX_ATTEMPTS:
        return {**previous, "skipped": True}
    with database.connect() as connection:
        work = pending_work(connection)
        worthwhile = compaction_worthwhile(connection)
    base = {"version": 1, "app_version": app_version, "attempts": attempts, "pending": work}
    if not work["inline_rows"] and not work["unsplit_canvases"]:
        result = {**base, "done": True, "status": "not_needed", "compact_pending": worthwhile, "finished_at": _now_ms()}
        database.save_setting(STORAGE_UPGRADE_SETTING, result)
        return result
    size = _database_bytes(database.path)
    required = size * 2 + DISK_RESERVE_BYTES
    free = shutil.disk_usage(database.path.parent).free
    if free < required:
        # 空间不足不计入失败次数，下次启动再检查。
        result = {**base, "done": False, "status": "deferred_space", "required_bytes": required, "free_bytes": free}
        database.save_setting(STORAGE_UPGRADE_SETTING, result)
        return result
    attempts += 1
    database.save_setting(STORAGE_UPGRADE_SETTING, {**base, "attempts": attempts, "done": False,
                                                    "status": "running", "started_at": _now_ms()})
    stamp = time.strftime("%Y%m%d-%H%M%S")
    safe_label = "".join(ch for ch in label if ch.isalnum() or ch in "-_") or "database"
    backup = backup_database(database.path, Path(backup_root) / f"storage-upgrade-{stamp}" / safe_label / database.path.name)
    started = time.perf_counter()
    images = database.migrate_inline_images()
    logs = database.migrate_canvas_logs()
    with database.connect() as connection:
        integrity = connection.execute("PRAGMA quick_check").fetchone()[0]
        after = business_counts(connection)
        remaining = pending_work(connection)
        worthwhile = compaction_worthwhile(connection)
    # 迁移不删除任何行；行数减少只可能来自用户同时删除，交给下次启动重新核对。
    decreased = sorted(t for t, n in backup["counts"].items() if t != "canvas_logs" and after.get(t, 0) < n)
    bad_media = _verify_persisted_media(database)
    ok = integrity == "ok" and not decreased and not bad_media and not remaining["unsplit_canvases"]
    result = {**base, "attempts": attempts, "done": ok, "status": "complete" if ok else "verify_failed",
              "backup": backup["path"], "backup_bytes": backup["bytes"], "rows_changed": images.get("rows_changed", 0),
              "rows_rejected": images.get("rejected", 0), "canvases_split": logs, "integrity": integrity,
              "decreased_tables": decreased, "bad_media": bad_media[:20], "remaining": remaining,
              "compact_pending": ok and worthwhile, "before_bytes": size, "after_bytes": _database_bytes(database.path),
              "elapsed_ms": round((time.perf_counter() - started) * 1000), "finished_at": _now_ms()}
    database.save_setting(STORAGE_UPGRADE_SETTING, result)
    return result


@contextmanager
def _heartbeat(path: Path, payload: dict[str, Any]) -> Iterator[None]:
    path.parent.mkdir(parents=True, exist_ok=True)
    stop = threading.Event()

    def beat():
        while True:
            try:
                path.write_text(json.dumps({**payload, "updated_at": _now_ms()}, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
            if stop.wait(1.0):
                return

    thread = threading.Thread(target=beat, name="startup-maintenance-heartbeat", daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=2)
        try:
            path.unlink()
        except OSError:
            pass


def _load_state(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(path: Path, state: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, path)


def _upgrade_marker(connection: sqlite3.Connection) -> dict[str, Any]:
    try:
        row = connection.execute("SELECT value_json FROM app_settings WHERE key=?", (STORAGE_UPGRADE_SETTING,)).fetchone()
        value = json.loads(row[0]) if row else {}
        return value if isinstance(value, dict) else {}
    except (sqlite3.Error, ValueError):
        return {}


def compact_pending_databases(data_root: Path, environ=os.environ) -> list[dict[str, Any]]:
    """开始服务前整理迁移后留下的空闲页。只有新版宿主会等待心跳，旧宿主下不执行。"""
    if environ.get(STARTUP_MAINTENANCE_ENV) != "1":
        return []
    data_root = Path(data_root)
    state_path = data_root / "system" / "storage-compaction.json"
    heartbeat = data_root / "run" / "startup-maintenance.json"
    state = _load_state(state_path)
    candidates = [data_root / "database" / "canvas.db", *sorted(data_root.glob("accounts/*/database/canvas.db"))]
    reports = []
    for path in candidates:
        if not path.is_file() or path.is_symlink():
            continue
        key = path.relative_to(data_root).as_posix()
        entry = state.get(key) if isinstance(state.get(key), dict) else {}
        if entry.get("done") or int(entry.get("attempts") or 0) >= COMPACTION_MAX_ATTEMPTS:
            continue
        connection = sqlite3.connect(str(path), timeout=COMPACTION_PROBE_TIMEOUT_SECONDS, isolation_level=None)
        try:
            marker = _upgrade_marker(connection)
            if not marker.get("done") or not marker.get("compact_pending"):
                continue
            if not compaction_worthwhile(connection):
                state[key] = {**entry, "done": True, "status": "not_needed", "finished_at": _now_ms()}
                _save_state(state_path, state)
                continue
            size = _database_bytes(path)
            free = shutil.disk_usage(path.parent).free
            if free < size * 2 + DISK_RESERVE_BYTES:
                state[key] = {**entry, "status": "deferred_space", "free_bytes": free}
                _save_state(state_path, state)
                continue
            # 先记录尝试再执行；整理中途被结束时 SQLite 自动回滚，下次计数后最多再试一次。
            entry = {**entry, "attempts": int(entry.get("attempts") or 0) + 1, "status": "running", "started_at": _now_ms()}
            state[key] = entry
            _save_state(state_path, state)
            started = time.perf_counter()
            with _heartbeat(heartbeat, {"status": "compacting", "database": key}):
                before = business_counts(connection)
                connection.execute("PRAGMA busy_timeout=30000")
                connection.execute("VACUUM")
                connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
                integrity = connection.execute("PRAGMA quick_check").fetchone()[0]
                after = business_counts(connection)
            ok = integrity == "ok" and before == after
            entry = {**entry, "done": ok, "status": "complete" if ok else "verify_failed", "integrity": integrity,
                     "before_bytes": size, "after_bytes": _database_bytes(path),
                     "elapsed_ms": round((time.perf_counter() - started) * 1000), "finished_at": _now_ms()}
        except sqlite3.Error as exc:
            entry = {**entry, "status": "error", "error": str(exc)[:300], "finished_at": _now_ms()}
        finally:
            connection.close()
        state[key] = entry
        _save_state(state_path, state)
        reports.append({key: entry})
    return reports
