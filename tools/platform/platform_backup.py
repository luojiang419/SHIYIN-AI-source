from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import time
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path


SNAPSHOT_PATTERN = re.compile(r"platform-\d{8}T\d{12}Z")
MANIFEST = "platform-backup.json"
EXCLUDED_DIRECTORIES = {"cache", "logs", "run", "temp", "backups", "hotfix-backups"}


def reparse(path: Path) -> bool:
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


def validate_containment(path: Path, root: Path) -> None:
    if path.resolve() != path or not path.is_relative_to(root):
        raise ValueError(f"拒绝处理超出范围或经过链接的路径：{path}")


def sqlite_backup(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as origin:
        with closing(sqlite3.connect(target)) as snapshot:
            origin.backup(snapshot, pages=256)
            snapshot.execute("PRAGMA journal_mode=DELETE")
    verify_database(target)


def verify_database(path: Path) -> None:
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as database:
        if database.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise RuntimeError(f"数据库快照校验失败：{path.name}")


def account_roots(data: Path) -> list[Path]:
    if not (data / "accounts").is_dir():
        return []
    return [path for path in (data / "accounts").iterdir() if path.is_dir() and not reparse(path)]


def selected_databases(data: Path) -> list[Path]:
    excluded = {path / folder for path in [data, *account_roots(data)] for folder in EXCLUDED_DIRECTORIES}
    databases = []
    for directory, children, names in os.walk(data):
        directory = Path(directory)
        children[:] = [name for name in children if directory / name not in excluded and not reparse(directory / name)]
        for name in names:
            path = directory / name
            if path.suffix.lower() in {".db", ".sqlite", ".sqlite3"} and not reparse(path):
                with path.open("rb") as handle:
                    if handle.read(16) == b"SQLite format 3\x00":
                        databases.append(path)
    return sorted(databases)


def managed_tree(root: Path):
    for directory, children, files in os.walk(root):
        directory = Path(directory)
        for name in [*children, *files]:
            path = directory / name
            if reparse(path):
                raise RuntimeError(f"快照包含重解析点：{path}")
        for name in files:
            yield directory / name


@contextmanager
def backup_lock(root: Path):
    lock = root / ".platform-backup.lock"
    with lock.open("x", encoding="ascii") as handle:
        handle.write(str(os.getpid()))
    try:
        yield
    finally:
        lock.unlink()


def mirror_files(data: Path, mirror: Path) -> None:
    excluded = [path / folder for path in [data, *account_roots(data)] for folder in sorted(EXCLUDED_DIRECTORIES)]
    command = [
        "robocopy.exe", str(data), str(mirror), "/MIR", "/XJ", "/R:1", "/W:1", "/COPY:DAT",
        "/NFL", "/NDL", "/NJH", "/NJS", "/NP",
        "/XD", *map(str, excluded),
        "/XF", "*.db", "*.sqlite", "*.sqlite3", "*-wal", "*-shm", "*-journal", "setup-token.txt",
    ]
    result = subprocess.run(command, capture_output=True, check=False)
    if result.returncode >= 8:
        raise RuntimeError(f"Robocopy 同步失败，退出代码 {result.returncode}")


def list_snapshots(root: Path) -> list[Path]:
    return sorted(
        (path for path in root.iterdir() if SNAPSHOT_PATTERN.fullmatch(path.name) and path.is_dir()
         and not reparse(path) and (path / MANIFEST).is_file()),
        reverse=True,
    )


def copy_snapshot_files(mirror: Path, staging: Path, previous: Path | None) -> int:
    count = 0
    for source in managed_tree(mirror):
        relative = source.relative_to(mirror)
        target = staging / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        old = previous / relative if previous else None
        if old and old.is_file() and old.resolve() == old and not reparse(old):
            before, after = old.stat(), source.stat()
            if (before.st_size, before.st_mtime_ns) == (after.st_size, after.st_mtime_ns):
                try:
                    os.link(old, target)
                    count += 1
                    continue
                except OSError:
                    pass
        shutil.copy2(source, target)
        count += 1
    return count


def publish_directory(staging: Path, destination: Path) -> None:
    delays = iter((.05, .15, .35, .75, 1.5))
    while True:
        try:
            staging.rename(destination)
            return
        except PermissionError as exc:
            delay = next(delays, None)
            if (delay is None or getattr(exc,"winerror",None) not in {5,32,33}
                    or not staging.is_dir() or destination.exists()):
                raise
            # 短时文件占用只重试目录发布，已经完成的复制和校验可直接复用。
            time.sleep(delay)


def create_snapshot(data: Path, root: Path, retain: int = 14) -> tuple[Path, dict]:
    data, root = data.resolve(strict=True), root.resolve()
    if data.is_relative_to(root) or root.is_relative_to(data):
        raise ValueError("备份目录与数据目录必须相互独立")
    if not 1 <= retain <= 365:
        raise ValueError("保留份数必须在 1 到 365 之间")
    databases = selected_databases(data)
    if not (data / "system/accounts.db") in databases:
        raise ValueError("数据目录缺少账号数据库")
    root.mkdir(parents=True, exist_ok=True)
    with backup_lock(root):
        mirror = root / ".platform-mirror"
        marker = root / ".platform-mirror-source"
        if marker.exists():
            if reparse(marker) or marker.read_text(encoding="utf-8") != str(data):
                raise ValueError("此备份目录属于另一份数据")
        else:
            if mirror.exists():
                raise ValueError("镜像目录已存在，无法确认来源")
            marker.write_text(str(data), encoding="utf-8")
        if mirror.exists() and reparse(mirror):
            raise ValueError("镜像目录不能是重解析点")
        previous = list_snapshots(root)
        destination = root / f"platform-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}"
        staging = Path(tempfile.mkdtemp(prefix=".platform-staging-", dir=root))
        try:
            for database in databases:
                sqlite_backup(database, staging / database.relative_to(data))
            mirror_files(data, mirror)
            count = copy_snapshot_files(mirror, staging, previous[0] if previous else None)
            manifest = {
                "format": "shiying.platform-backup/1",
                "databases": [path.relative_to(data).as_posix() for path in databases],
                "files": count + len(databases),
            }
            (staging / MANIFEST).write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
            publish_directory(staging,destination)
        finally:
            if staging.exists():
                validate_containment(staging, root)
                shutil.rmtree(staging)
        for old in list_snapshots(root)[retain:]:
            validate_containment(old, root)
            read_manifest(old)
            shutil.rmtree(old)
    return destination, manifest


def read_manifest(snapshot: Path) -> dict:
    manifest_path = snapshot / MANIFEST
    validate_containment(manifest_path, snapshot)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != "shiying.platform-backup/1":
        raise ValueError("不支持的备份格式")
    return manifest


def restore_snapshot(snapshot: Path, target: Path) -> dict:
    snapshot, target = snapshot.resolve(strict=True), target.resolve()
    if snapshot.is_relative_to(target) or target.is_relative_to(snapshot):
        raise ValueError("目标目录与备份目录必须相互独立")
    if target.exists() and (not target.is_dir() or any(target.iterdir())):
        raise ValueError("恢复仅支持不存在或为空的数据目录")
    manifest = read_manifest(snapshot)
    files = [file for file in managed_tree(snapshot) if file != snapshot / MANIFEST]
    if len(files) != manifest["files"]:
        raise ValueError("快照文件数量与清单不一致")
    for relative in manifest["databases"]:
        database = snapshot / relative
        validate_containment(database, snapshot)
        verify_database(database)
    target.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".platform-restore-", dir=target.parent))
    try:
        for file in files:
            output = staging / file.relative_to(snapshot)
            output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(file, output)
        if target.is_dir():
            target.rmdir()
        publish_directory(staging,target)
    finally:
        if staging.exists():
            validate_containment(staging, target.parent)
            shutil.rmtree(staging)
    return manifest
