from __future__ import annotations

import sqlite3
from unittest.mock import patch

import main
from canvas_core.database import CanvasDatabase, _close_database_connections


def test_touch_canvas_returns_incremented_revision_and_prevents_first_save_conflict(tmp_path):
    database = CanvasDatabase(tmp_path / "canvas.db")
    database.initialize()
    try:
        with patch.object(main, "DATABASE", database):
            created = main.new_canvas(title="新工程")
            assert created["revision"] == 1
            assert created["nodes"] == []

            touched = main.touch_canvas_sync(created["id"])
            assert touched["revision"] == 2
            assert touched["canvas"]["revision"] == 2
            assert touched["updated_at"] >= created["updated_at"]

            saved = main.update_canvas_sync(
                created["id"],
                main.CanvasSaveRequest(
                    title="新工程",
                    icon="🧩",
                    nodes=[{"id": "n1", "type": "image", "url": "/assets/output/a.png"}],
                    connections=[],
                    viewport={"x": 0, "y": 0, "scale": 1},
                    base_updated_at=int(touched["updated_at"]),
                    base_revision=int(touched["revision"]),
                ),
            )
            assert saved["canvas"]["revision"] == 3
            assert len(saved["canvas"]["nodes"]) == 1

            reloaded = database.get_canvas(created["id"])
            assert reloaded is not None
            assert reloaded["revision"] == 3
            assert [node["id"] for node in reloaded["nodes"]] == ["n1"]
    finally:
        database.close_connections()


def test_database_close_connections_tolerates_failing_handle_and_keeps_closing_rest(tmp_path):
    database = CanvasDatabase(tmp_path / "canvas.db", reuse_connections=True)
    database.initialize()
    closed = []

    class BrokenHandle:
        def close(self):
            raise sqlite3.ProgrammingError("closed in another thread")

    class GoodHandle:
        def close(self):
            closed.append(True)

    database._idle_connections[(1, 1)] = BrokenHandle()
    database._idle_connections[(1, 2)] = GoodHandle()
    _close_database_connections()
    assert closed == [True]
    assert not database._idle_connections


def test_database_connection_uses_extended_busy_timeout(tmp_path):
    database = CanvasDatabase(tmp_path / "canvas.db")
    database.initialize()
    with database.connect() as connection:
        busy_timeout = int(connection.execute("PRAGMA busy_timeout").fetchone()[0])
    assert busy_timeout >= 10000


def test_new_canvas_touch_save_and_restart_reload_roundtrip(tmp_path):
    db_path = tmp_path / "canvas.db"
    database = CanvasDatabase(db_path, reuse_connections=True)
    database.initialize()
    try:
        with patch.object(main, "DATABASE", database):
            created = main.create_canvas_sync(main.CanvasCreateRequest(title="重启验证工程"))["canvas"]
            canvas_id = created["id"]
            assert created["revision"] == 1

            loaded = main.load_canvas_with_media_versions(canvas_id)["canvas"]
            assert loaded["revision"] == 1
            assert loaded["nodes"] == []

            touched = main.touch_canvas_sync(canvas_id)
            assert touched["revision"] == 2
            assert touched["canvas"]["revision"] == 2

            # 前端同步 touch 返回的 revision 后首次保存不再 409
            payload = main.CanvasSaveRequest(
                title="重启验证工程",
                icon="🧩",
                nodes=[
                    {"id": "img-1", "type": "image", "url": "/assets/input/ref.png"},
                    {"id": "gen-1", "type": "generator", "prompt": "studio portrait"},
                    {"id": "out-1", "type": "output", "images": [{"url": "/assets/output/gen.png"}]},
                ],
                connections=[{"id": "c-1", "from": "img-1", "to": "gen-1"}],
                viewport={"x": 10, "y": 20, "scale": 1},
                base_updated_at=int(touched["updated_at"]),
                base_revision=int(touched["revision"]),
            )
            saved = main.update_canvas_sync(canvas_id, payload)["canvas"]
            assert saved["revision"] == 3
            assert len(saved["nodes"]) == 3
    finally:
        database.close_connections()

    # 模拟进程重启后重新打开数据库
    restarted = CanvasDatabase(db_path, reuse_connections=True)
    restarted.initialize()
    try:
        with patch.object(main, "DATABASE", restarted):
            after_restart = main.load_canvas_with_media_versions(canvas_id)["canvas"]
            assert after_restart["revision"] == 3
            assert [node["id"] for node in after_restart["nodes"]] == ["img-1", "gen-1", "out-1"]
            assert len(after_restart["connections"]) == 1
    finally:
        restarted.close_connections()
