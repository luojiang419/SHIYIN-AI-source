"""启动维护回归：忙库不阻塞启动，周期内不重复扫描，异常仍能恢复。"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import sqlite3
import time
from unittest.mock import patch

import pytest

from canvas_core.data_layout import DataLayout
from canvas_core.maintenance import MaintenanceManager
from canvas_core import storage_upgrade


def manager_for(root):
    layout = DataLayout.from_root(root)
    layout.ensure()
    return MaintenanceManager(layout)


def test_completed_scan_survives_restart_and_does_not_traverse_files(tmp_path):
    manager = manager_for(tmp_path)
    first = manager.run_if_due()
    restarted = manager_for(tmp_path)
    with patch.object(restarted, "_trim_cache", side_effect=AssertionError("重复扫描缓存")):
        report = restarted.run_if_due()
    assert report["skipped"] is True
    assert report["completed_at"] == first["completed_at"]
    assert restarted.latest_report()["status"] == "complete"


def test_changed_limit_and_manual_run_still_scan(tmp_path):
    manager = manager_for(tmp_path)
    manager.run_once()
    manager.layout.app_config.write_text(json.dumps({"cache_max_bytes": 1234}), encoding="utf-8")
    with patch.object(manager, "_trim_cache", wraps=manager._trim_cache) as scan:
        assert not manager.run_if_due().get("skipped")
        assert manager.run_if_due()["skipped"]
        manager.run_once()
    assert scan.call_count == 2


@pytest.mark.parametrize("state", ["expired", "future", "error", "broken"])
def test_expired_invalid_or_failed_report_does_not_disable_cleanup(tmp_path, state):
    manager = manager_for(tmp_path)
    report = manager.run_once()
    if state == "expired":
        report["completed_at"] -= 2 * manager.interval_seconds * 1000
    elif state == "future":
        report["completed_at"] += 60000
    elif state == "error":
        report["status"] = "error"
    else:
        report["completed_at"] = "invalid"
    manager._report_path.write_text(json.dumps(report), encoding="utf-8")
    restarted = manager_for(tmp_path)
    with patch.object(restarted, "_trim_cache", wraps=restarted._trim_cache) as scan:
        assert not restarted.run_if_due().get("skipped")
    scan.assert_called_once()


def test_concurrent_startup_and_periodic_check_share_one_scan(tmp_path):
    manager = manager_for(tmp_path)
    with patch.object(manager, "_trim_cache", wraps=manager._trim_cache) as scan:
        with ThreadPoolExecutor(max_workers=4) as pool:
            reports = list(pool.map(lambda _: manager.run_if_due(), range(4)))
    assert scan.call_count == 1
    assert sum(bool(report.get("skipped")) for report in reports) == 3


def test_report_write_failure_keeps_cleanup_available(tmp_path):
    manager = manager_for(tmp_path)
    with patch("canvas_core.maintenance.atomic_write_json", side_effect=OSError("只读文件")):
        report = manager.run_if_due()
    assert report["status"] == "complete"
    assert "state_error" in report
    assert manager.run_if_due()["skipped"]


def test_busy_optional_database_probe_has_short_wait_and_retries(tmp_path):
    path = tmp_path / "database" / "canvas.db"
    path.parent.mkdir()
    with sqlite3.connect(path) as connection:
        connection.execute("CREATE TABLE app_settings(key TEXT PRIMARY KEY, value_json TEXT)")
        connection.execute("INSERT INTO app_settings VALUES(?,?)", (storage_upgrade.STORAGE_UPGRADE_SETTING,
                           json.dumps({"done": True, "compact_pending": True})))
    locker = sqlite3.connect(path, isolation_level=None)
    try:
        locker.execute("BEGIN EXCLUSIVE")
        started = time.monotonic()
        reports = storage_upgrade.compact_pending_databases(tmp_path, {storage_upgrade.STARTUP_MAINTENANCE_ENV: "1"})
        elapsed = time.monotonic() - started
        assert reports == []
        assert elapsed < 1.0, elapsed
        assert not (tmp_path / "system/storage-compaction.json").exists()
    finally:
        locker.rollback()
        locker.close()
    # 锁释放后仍会重试，不能把暂时无法读取的数据库标记为完成。
    with patch.object(storage_upgrade, "compaction_worthwhile", return_value=False) as checked:
        storage_upgrade.compact_pending_databases(tmp_path, {storage_upgrade.STARTUP_MAINTENANCE_ENV: "1"})
    checked.assert_called_once()


def test_routine_maintenance_leaves_first_screen_window_before_scanning(tmp_path, monkeypatch):
    monkeypatch.setenv("CANVAS_DATA_DIR", str(tmp_path / "data"))
    import main
    delays = []
    async def first_delay(seconds):
        delays.append(seconds)
        raise asyncio.CancelledError
    with patch.object(main.asyncio, "sleep", first_delay):
        with pytest.raises(asyncio.CancelledError):
            asyncio.run(main.run_deferred_startup_maintenance())
    assert delays[0] >= 30
    assert main.STARTUP_RECOVERY_DELAY_SECONDS < delays[0]
