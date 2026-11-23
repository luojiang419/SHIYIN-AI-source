"""旧版未迁移数据库升级：读取保真、自动备份迁移、空间整理，任何一步都不能丢数据。"""
import json
import shutil
import sqlite3
from collections import namedtuple

from canvas_core import storage_upgrade
from canvas_core.database import CanvasDatabase


INLINE_PNG = (
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def legacy_canvas(canvas_id="legacy"):
    return {
        "id": canvas_id,
        "title": "旧版画布",
        "kind": "classic",
        "project": "default",
        "updated_at": 1700000000000,
        "created_at": 1700000000000,
        "nodes": [
            {"id": "img", "type": "image", "x": 1, "y": 2, "url": INLINE_PNG},
            {"id": "out", "type": "output", "x": 3, "y": 4, "images": [{"url": "/assets/output/a.png"}],
             "meta": {"logs": "节点内同名字段不是画布日志"}},
        ],
        "connections": [{"id": "c1", "from": "img", "to": "out"}],
        "viewport": {"x": 0, "y": 0, "scale": 1},
        "logs": [{"id": "log-1", "status": "success", "refs": [INLINE_PNG]}, {"status": "failed"}],
    }


def write_legacy_row(db, canvas):
    # 旧版本把日志和内联图片直接放在 payload_json 中，且没有拆表标记。
    with sqlite3.connect(db.path) as connection:
        connection.execute(
            "INSERT INTO canvases(id,project_id,kind,title,created_at,node_count,updated_at,revision,payload_json,logs_split)"
            " VALUES(?,?,?,?,?,?,?,?,?,0)",
            (canvas["id"], "default", "classic", canvas["title"], canvas["created_at"], len(canvas["nodes"]),
             canvas["updated_at"], 7, json.dumps(canvas, ensure_ascii=False)),
        )
        connection.execute(
            "INSERT INTO generation_history(id,created_at,payload_json) VALUES(?,?,?)",
            (f"h-{canvas['id']}", 1.0, json.dumps({"id": f"h-{canvas['id']}", "references": [INLINE_PNG]})),
        )


def essential(canvas):
    return {key: canvas.get(key) for key in ("nodes", "connections", "logs", "title", "viewport")}


def legacy_database(tmp_path, count=1):
    db = CanvasDatabase(tmp_path / "database/canvas.db", reuse_connections=True)
    db.initialize()
    originals = [legacy_canvas(f"legacy-{i}") for i in range(count)]
    for canvas in originals:
        write_legacy_row(db, canvas)
    return db, originals


def test_unmigrated_canvas_reads_and_saves_without_loss(tmp_path):
    db, (original,) = legacy_database(tmp_path)
    loaded = db.get_canvas(original["id"])
    assert essential(loaded) == essential(original)

    # 升级后首次保存：日志拆表，内联图片换成字节相同的文件，其余内容不变。
    db.save_canvas(dict(loaded), touch=False)
    with sqlite3.connect(db.path) as connection:
        payload, split = connection.execute("SELECT payload_json, logs_split FROM canvases").fetchone()
    assert split == 1 and "logs" not in json.loads(payload) and "data:image" not in payload
    restarted = CanvasDatabase(db.path)
    restarted.initialize()
    saved = restarted.get_canvas(original["id"])
    assert restarted.inline_media_equivalent(essential(original), essential(saved))
    db.close_connections()


def test_payload_logs_win_after_rollback_to_old_writer(tmp_path):
    # 回退旧版后，旧代码会把日志写回 payload；再次升级时以 payload 为准，不读残留拆表。
    db = CanvasDatabase(tmp_path / "database/canvas.db")
    db.initialize()
    canvas = legacy_canvas()
    db.save_canvas(dict(canvas), touch=False)
    newer = {**canvas, "logs": [{"id": "after-rollback"}], "nodes": canvas["nodes"] + [{"id": "new", "type": "text"}]}
    with sqlite3.connect(db.path) as connection:
        connection.execute("UPDATE canvases SET payload_json=? WHERE id='legacy'", (json.dumps(newer, ensure_ascii=False),))
    assert essential(db.get_canvas("legacy")) == essential(newer)


def test_equivalence_rejects_any_non_image_change(tmp_path):
    db = CanvasDatabase(tmp_path / "database/canvas.db")
    db.initialize()
    url = db.persist_inline_image(INLINE_PNG)
    assert db.inline_media_equivalent({"a": [INLINE_PNG, "x"]}, {"a": [url, "x"]})
    assert not db.inline_media_equivalent({"a": [INLINE_PNG, "x"]}, {"a": [url, "y"]})
    assert not db.inline_media_equivalent({"a": "text"}, {"a": url})
    assert not db.inline_media_equivalent({"a": INLINE_PNG}, {"a": url, "b": 1})


def test_automatic_upgrade_backs_up_then_migrates_once(tmp_path):
    db, originals = legacy_database(tmp_path, count=3)
    report = storage_upgrade.upgrade_database(db, tmp_path / "backups", "admin", "2.0.26")
    assert report["status"] == "complete" and report["done"] and report["canvases_split"] == 3
    assert report["rows_changed"] >= 4 and report["rows_rejected"] == 0

    # 备份是迁移前的完整副本，原样可读。
    with sqlite3.connect(report["backup"]) as backup:
        rows = {r[0]: json.loads(r[1]) for r in backup.execute("SELECT id,payload_json FROM canvases")}
    assert {key: essential(value) for key, value in rows.items()} == {c["id"]: essential(c) for c in originals}

    with sqlite3.connect(db.path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM canvases WHERE logs_split=0").fetchone()[0] == 0
        assert connection.execute(
            "SELECT COUNT(*) FROM generation_history WHERE instr(payload_json,'data:image')>0").fetchone()[0] == 0
    for original in originals:
        assert db.inline_media_equivalent(essential(original), essential(db.get_canvas(original["id"])))

    again = storage_upgrade.upgrade_database(db, tmp_path / "backups", "admin", "2.0.26")
    assert again["skipped"] and len(list((tmp_path / "backups").iterdir())) == 1
    db.close_connections()


def test_upgrade_waits_when_disk_space_is_insufficient(tmp_path, monkeypatch):
    db, (original,) = legacy_database(tmp_path)
    Usage = namedtuple("Usage", "total used free")
    monkeypatch.setattr(storage_upgrade.shutil, "disk_usage", lambda _path: Usage(1, 1, 0))
    report = storage_upgrade.upgrade_database(db, tmp_path / "backups", "admin")
    assert report["status"] == "deferred_space" and not report["done"] and report["attempts"] == 0
    assert essential(db.get_canvas(original["id"])) == essential(original)
    assert not (tmp_path / "backups").exists()
    db.close_connections()


def test_compaction_runs_only_for_hosts_that_wait(tmp_path):
    root = tmp_path / "data"
    db = CanvasDatabase(root / "database/canvas.db")
    db.initialize()
    big = {"id": "h-big", "references": [], "prompt": "x" * (40 * 1024 * 1024)}
    db.prepend_history(big)
    keep = legacy_canvas("keep")
    db.save_canvas(dict(keep), touch=False)
    db.delete_history_ids(["h-big"])
    with db.connect() as connection:
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
        worthwhile = storage_upgrade.compaction_worthwhile(connection)
    assert worthwhile
    db.save_setting(storage_upgrade.STORAGE_UPGRADE_SETTING, {"done": True, "compact_pending": True})
    before = db.path.stat().st_size

    assert storage_upgrade.compact_pending_databases(root, environ={}) == []
    assert db.path.stat().st_size == before

    reports = storage_upgrade.compact_pending_databases(root, environ={storage_upgrade.STARTUP_MAINTENANCE_ENV: "1"})
    entry = reports[0]["database/canvas.db"]
    assert entry["status"] == "complete" and entry["attempts"] == 1
    assert db.path.stat().st_size < before / 2
    assert not (root / "run/startup-maintenance.json").exists()
    assert db.inline_media_equivalent(essential(keep), essential(db.get_canvas("keep")))
    # 已完成的库不再整理。
    assert storage_upgrade.compact_pending_databases(root, environ={storage_upgrade.STARTUP_MAINTENANCE_ENV: "1"}) == []


def test_real_old_backup_upgrades_without_loss(tmp_path):
    source = tmp_path / "missing"
    candidates = [
        r"D:\Program Files\SHIYIN AI\data\backups\kling-recovery-20260819-124313\canvas.db",
    ]
    for candidate in candidates:
        try:
            shutil.copy2(candidate, tmp_path / "old.db")
            source = tmp_path / "old.db"
            break
        except OSError:
            continue
    if not source.exists():
        return
    (tmp_path / "data/database").mkdir(parents=True)
    target = tmp_path / "data/database/canvas.db"
    shutil.move(source, target)
    with sqlite3.connect(target) as connection:
        before = {r[0]: json.loads(r[1]) for r in connection.execute("SELECT id,payload_json FROM canvases")}
    db = CanvasDatabase(target, reuse_connections=True)
    db.initialize()
    report = storage_upgrade.upgrade_database(db, tmp_path / "backups", "admin")
    assert report["done"], report
    for canvas_id, canvas in before.items():
        assert db.inline_media_equivalent(essential(canvas), essential(db.get_canvas(canvas_id)))
    db.close_connections()
