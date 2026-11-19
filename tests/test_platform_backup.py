import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(not shutil.which("robocopy.exe"), reason="需要 Windows Robocopy")
def test_live_backup_and_restore_copies_databases_and_media(tmp_path):
    data = tmp_path / "source"
    backups = tmp_path / "backups"
    restore = tmp_path / "restored"
    names = [
        "system/accounts.db", "database/canvas.db", "accounts/u1/database/canvas.db",
        "sharing/sharing.db", "platform/platform.db", "ai-set/projects.sqlite3",
    ]
    connections = []
    try:
        for name in names:
            path = data / name
            path.parent.mkdir(parents=True, exist_ok=True)
            db = sqlite3.connect(path)
            connections.append(db)
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE users (value TEXT)")
            db.execute("INSERT INTO users VALUES (?)", (name,))
            db.commit()
        relative_media = Path("platform/media/ab/asset.png")
        path = data / relative_media
        path.parent.mkdir(parents=True)
        path.write_bytes(b"demo image")
        (data / "system/setup-token.txt").write_text("do not backup", encoding="utf-8")
        (data / "run").mkdir()
        (data / "run/active.json").write_text("do not restore", encoding="utf-8")
        command = [sys.executable, "-X", "utf8", str(ROOT / "tools/platform/backup-platform.py"),
                   "--data-dir", str(data), "--backup-dir", str(backups), "--retain", "1"]
        for content in (b"demo image", b"new image bytes"):
            path.write_bytes(content)
            result = subprocess.run(command, capture_output=True, encoding="utf-8", timeout=60)
            assert result.returncode == 0, result.stdout + result.stderr
        snapshots = sorted(backups.glob("platform-*"))
        assert len(snapshots) == 1
        command = [sys.executable, "-X", "utf8", str(ROOT / "tools/platform/restore-platform.py"),
                   "--snapshot", str(snapshots[0]), "--data-dir", str(restore)]
        work = subprocess.run(command, capture_output=True, encoding="utf-8", timeout=60)
        assert work.returncode == 0, work.stdout + work.stderr
        assert (restore / relative_media).read_bytes() == b"new image bytes"
        assert not (restore / "run/active.json").exists()
        assert not (restore / "system/setup-token.txt").exists()
        for name in names:
            with sqlite3.connect(restore / name) as db:
                assert db.execute("SELECT value FROM users").fetchone() == (name,)
        assert subprocess.run(command, capture_output=True, encoding="utf-8", timeout=60).returncode != 0
    finally:
        for connection in connections:
            connection.close()
