from __future__ import annotations

import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

from ..accounts import now_ms


def migration_statements(source: str):
    statement = ""
    for line in source.splitlines(keepends=True):
        statement += line
        if sqlite3.complete_statement(statement):
            yield statement
            statement = ""
    if any(line.strip() and not line.lstrip().startswith("--") for line in statement.splitlines()):
        raise ValueError("平台迁移包含未结束的 SQL 语句")


class PlatformStore:
    def __init__(self, data_root: Path, migrations: Path | None = None) -> None:
        self.root = Path(data_root) / "platform"
        self.path = self.root / "platform.db"
        self.migrations = migrations or Path(__file__).with_name("migrations")

    def connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, isolation_level=None, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=5000")
        return db

    @contextmanager
    def read(self):
        db = self.connect()
        try:
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            yield db
        finally:
            db.close()

    @contextmanager
    def write(self):
        db = self.connect()
        try:
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def initialize(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
        with self.write() as db:
            db.execute("CREATE TABLE IF NOT EXISTS schema_migrations "
                       "(version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)")
            applied = {row[0] for row in db.execute("SELECT version FROM schema_migrations")}
            files = sorted(self.migrations.glob("[0-9][0-9][0-9][0-9]_*.sql"))
            versions = [file.name.split("_", 1)[0] for file in files]
            if not files or len(set(versions)) != len(versions):
                raise RuntimeError("平台数据库迁移文件缺失或编号重复")
            if applied.difference(versions):
                raise RuntimeError("平台数据库版本高于当前程序")
            for file, version in zip(files, versions):
                if version in applied:
                    continue
                for statement in migration_statements(file.read_text(encoding="utf-8")):
                    db.execute(statement)
                db.execute("INSERT INTO schema_migrations VALUES (?,?)", (version, now_ms()))

    def is_writable(self) -> bool:
        try:
            with self.write():
                pass
        except sqlite3.Error:
            return False
        return True
