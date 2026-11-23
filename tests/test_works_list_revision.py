"""任务331第二批：作品列表修订号、快照失效范围、只复制当前页与旧行为兼容。"""
import asyncio
import copy
import os
import tempfile
import unittest
import urllib.parse
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from canvas_core import works_snapshot
from canvas_core.database import CanvasDatabase


def legacy_list_page(main, works, favorite=None, kind="", search="", limit=500, cursor="",
                     include_trashed=False, sort_order="desc", media_type="all", trashed_only=False):
    """HEAD 版 list_generated_works_sync 的筛选/分页逻辑（整表深拷贝后处理），作为兼容基准。"""
    works = copy.deepcopy(works)
    normalized_kind = str(kind or "").strip().lower()
    normalized_media = str(media_type or "all").strip().lower()
    if normalized_media not in {"all", "image", "video"}:
        normalized_media = "all"
    filtered = []
    query = str(search or "").strip().lower()
    for item in works:
        if trashed_only and not item.get("trashed"):
            continue
        if not include_trashed and not trashed_only and item.get("trashed"):
            continue
        if favorite is True and not item.get("favorite"):
            continue
        if normalized_kind and str(item.get("kind") or "").lower() != normalized_kind:
            continue
        if normalized_media != "all" and main.work_media_type(item) != normalized_media:
            continue
        if query:
            haystack = " ".join(str(item.get(key) or "") for key in ("name", "original_name", "prompt", "model", "operation", "url", "canvas_title")).lower()
            if query not in haystack:
                continue
        filtered.append(item)
    reverse = str(sort_order or "desc").lower() != "asc"
    filtered.sort(key=lambda item: (float(item.get("created_at") or 0), str(item.get("id") or "")), reverse=reverse)
    main.normalize_work_display_names(filtered)
    offset = 0
    if cursor:
        try:
            offset = max(0, int(str(cursor).rsplit("#", 1)[1]))
        except (IndexError, ValueError):
            offset = 0
    safe_limit = max(1, min(1000, int(limit or 500)))
    page_items = filtered[offset:offset + safe_limit]
    next_cursor = f"works#{offset + len(page_items)}" if offset + len(page_items) < len(filtered) else ""
    main.normalize_work_display_names(page_items, offset)
    for item in page_items:
        source = item.get("preview_source") or item.get("url") or ""
        if main.internal_media_request_path(source) and item.get("resource_status") == "local":
            item["preview_url"] = "/api/media-preview?" + urllib.parse.urlencode({
                "url": source, "w": 512, "rev": item.get("media_revision", ""),
            })
    return {"works": page_items, "total": len(filtered), "next_cursor": next_cursor}


class WorksRevisionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main = main

    def setUp(self):
        self._root = tempfile.TemporaryDirectory()
        root = Path(self._root.name)
        self.output = root / "output"
        self.input = root / "input"
        self.atlas = root / "atlas"
        for folder in (self.output, self.input, self.atlas / "jobs"):
            folder.mkdir(parents=True)
        self.db = CanvasDatabase(root / "canvas.db")
        self.db.initialize()
        for index in range(12):
            name = f"work_{index:02d}.png"
            Image.new("RGB", (6, 6), (index * 10, 0, 0)).save(self.output / name)
            references = [{"url": "/assets/input/ref.png"}]
            if index % 4 == 0:
                references.append({"url": "data:image/png;base64," + "A" * 2048, "name": "inline.png"})
            self.db.prepend_history({
                "id": f"history-{index:02d}",
                "type": "ecommerce" if index % 2 else "online",
                "timestamp": 1000 + index,
                "prompt": f"prompt {index} {'red' if index % 3 == 0 else 'blue'}",
                "images": [f"/assets/output/{name}"],
                "inputs": references,
            })
        Image.new("RGB", (6, 6), "blue").save(self.input / "canvas_a.png")
        self.db.save_canvas({"id": "canvas-1", "title": "画布一", "nodes": [
            {"id": "n1", "type": "image", "url": "/assets/input/canvas_a.png", "x": 0, "y": 0, "created_at": 5000},
        ], "connections": []})
        self.patches = [
            patch.object(self.main, "DATABASE", self.db),
            patch.object(self.main, "OUTPUT_OUTPUT_DIR", str(self.output)),
            patch.object(self.main, "OUTPUT_INPUT_DIR", str(self.input)),
            patch.object(self.main.atlas_edit_jobs, "data_root", return_value=self.atlas),
            patch.object(self.main, "publish_entity_changed"),
        ]
        for item in self.patches:
            item.start()
        self.main.WORKS_SNAPSHOT_CACHE.clear()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.main.WORKS_SNAPSHOT_CACHE.clear()
        self._root.cleanup()

    def revision(self):
        return asyncio.run(self.main.get_works_revision())["revision"]

    def counting_builder(self):
        calls = []
        original = self.main.works_list_snapshot

        def build():
            calls.append(1)
            return original()
        return calls, patch.object(self.main, "works_list_snapshot", side_effect=build)

    def test_revision_route_is_registered_and_cheap(self):
        routes = {(route.path, tuple(sorted(route.methods or ()))) for route in self.main.app.routes if hasattr(route, "methods")}
        self.assertIn(("/api/works/revision", ("GET",)), routes)
        calls, builder = self.counting_builder()
        with builder:
            first = self.revision()
            second = self.revision()
        self.assertEqual(calls, [], "修订号接口不应重建作品快照")
        self.assertEqual(first, second)
        self.assertRegex(first, r"^[0-9a-f]{20}$")

    def test_revision_changes_after_work_changes(self):
        seen = {self.revision()}
        self.db.prepend_history({"id": "history-new", "type": "online", "timestamp": 2000, "images": ["/assets/output/new.png"]})
        seen.add(self.revision())
        work_id = self.main.work_item_id("history-03", 0, "/assets/output/work_03.png")
        self.main.update_work_metadata(work_id, favorite=True)
        seen.add(self.revision())
        self.main.update_work_metadata(work_id, favorite=False)
        seen.add(self.revision())
        # 画布资产作品的收藏只写元数据文档，不进 work_items，也必须改变修订号。
        canvas_id = self.main.list_generated_works_sync(limit=100)["works"]
        canvas_work = next(item for item in canvas_id if item.get("source") == "canvas")
        self.main.update_work_metadata(canvas_work["id"], trashed=True)
        seen.add(self.revision())
        canvas = self.db.get_canvas("canvas-1")
        canvas["nodes"].append({"id": "n2", "type": "image", "url": "/assets/input/canvas_b.png", "x": 10, "y": 0})
        self.db.save_canvas(canvas)
        seen.add(self.revision())
        self.db.delete_history_ids(["history-new"])
        seen.add(self.revision())
        self.assertEqual(len(seen), 7, "每次作品相关变化都应产生新的修订号")

    def test_unrelated_writes_keep_revision_and_snapshot(self):
        calls, builder = self.counting_builder()
        with builder:
            first = self.main.list_generated_works_sync(limit=5)
            revision = self.revision()
            self.assertEqual(first["revision"], revision)
            self.db.save_setting("global_preferences", {"theme": "dark"})
            self.db.put_document("ecommerce", "drafts", {"draft": 1})
            self.db.upsert_task("ecommerce", {"id": "task-1", "status": "running", "updated_at": 1})
            self.db.next_revision("preference", "global")
            canvas = self.db.get_canvas("canvas-1")
            canvas["nodes"][0]["x"] = 300
            canvas["viewport"] = {"x": 10, "y": 20, "scale": 1.5}
            self.db.save_canvas(canvas)
            self.assertEqual(self.revision(), revision, "与作品无关的写入不应改变修订号")
            second = self.main.list_generated_works_sync(limit=5)
            self.assertEqual(len(calls), 1, "与作品无关的写入不应触发快照重建")
            self.assertEqual(second["revision"], revision)
            self.main.update_work_metadata(first["works"][0]["id"], favorite=True)
            third = self.main.list_generated_works_sync(limit=5)
        self.assertEqual(len(calls), 2)
        self.assertNotEqual(third["revision"], revision)
        self.assertTrue(third["works"][0]["favorite"])

    def test_list_copies_only_current_page_and_never_mutates_snapshot(self):
        self.main.list_generated_works_sync(limit=3)
        key = str(self.db.path)
        snapshot = self.main.WORKS_SNAPSHOT_CACHE._entries[key][2]
        before = copy.deepcopy(snapshot)
        with patch.object(works_snapshot.copy, "deepcopy", side_effect=AssertionError("不应整表深拷贝")):
            page = self.main.list_generated_works_sync(limit=3, cursor="works#3")
        self.assertIs(self.main.WORKS_SNAPSHOT_CACHE._entries[key][2], snapshot)
        snapshot_ids = {id(item) for item in snapshot}
        for item in page["works"]:
            self.assertNotIn(id(item), snapshot_ids)
            item["name"] = "mutated"
            item["references"].append({"url": "/mutated.png"})
        self.assertEqual(snapshot, before)
        self.assertEqual(len(page["works"]), 3)

    def test_filters_cursor_and_flags_match_legacy_behavior(self):
        work_ids = [self.main.work_item_id(f"history-{index:02d}", 0, f"/assets/output/work_{index:02d}.png") for index in range(12)]
        self.main.update_work_metadata(work_ids[1], favorite=True)
        self.main.update_work_metadata(work_ids[2], trashed=True)
        self.main.update_work_metadata(work_ids[5], name="同名")
        self.main.update_work_metadata(work_ids[6], name="同名")
        self.main.WORKS_SNAPSHOT_CACHE.clear()
        snapshot = self.main.works_list_snapshot()
        cases = [
            {}, {"limit": 4}, {"limit": 4, "cursor": "works#4"}, {"limit": 4, "cursor": "works#8"},
            {"favorite": True}, {"trashed_only": True}, {"include_trashed": True, "limit": 5, "cursor": "works#5"},
            {"kind": "ecommerce", "limit": 3}, {"search": "red"}, {"sort_order": "asc", "limit": 4, "cursor": "works#2"},
            {"media_type": "image", "limit": 100}, {"media_type": "video"},
        ]
        with patch.object(self.main.WORKS_SNAPSHOT_CACHE, "get", return_value=snapshot):
            for params in cases:
                actual = self.main.list_generated_works_sync(**params)
                expected = legacy_list_page(self.main, snapshot, **params)
                actual.pop("revision")
                actual_cursor = actual.pop('next_cursor')
                expected_cursor = expected.pop('next_cursor')
                self.assertEqual(bool(actual_cursor), bool(expected_cursor), params)
                if actual_cursor:
                    import base64, json
                    decoded = json.loads(base64.urlsafe_b64decode(actual_cursor[8:] + '=' * (-len(actual_cursor[8:]) % 4)))
                    self.assertEqual(decoded[0], int(expected_cursor.rsplit('#', 1)[1]))
                self.assertEqual(actual, expected, params)
        listed = self.main.list_generated_works_sync(limit=100, include_trashed=True)
        omitted = [item for item in listed["works"] if item.get("references_omitted")]
        self.assertEqual(len(omitted), 3)
        self.assertNotIn("data:", repr(listed))
        self.assertEqual(sum(1 for item in listed["works"] if item["trashed"]), 1)
        self.assertEqual(sum(1 for item in listed["works"] if item["favorite"]), 1)

    def test_revision_is_empty_when_snapshot_was_not_cached(self):
        stamps = iter(range(100))
        with patch.object(self.main, "works_snapshot_stamp", side_effect=lambda: next(stamps)):
            result = self.main.list_generated_works_sync(limit=2)
        self.assertEqual(result["revision"], "")
        self.assertEqual(len(result["works"]), 2)

    def test_media_probe_reuses_format_detection_until_file_changes(self):
        target = self.output / "work_00.png"
        cache = works_snapshot.MediaProbeCache()
        with patch.object(works_snapshot, "_file_image_info", wraps=works_snapshot._file_image_info) as detect:
            first = cache.probe(target)
            second = cache.probe(target)
            self.assertEqual(detect.call_count, 1)
            self.assertEqual(first[1], second[1])
            stat = os.stat(target)
            os.utime(target, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
            cache.probe(target)
            self.assertEqual(detect.call_count, 2)
        target.unlink()
        self.assertIsNone(cache.probe(target))

    def test_finalize_treats_vanished_file_as_missing(self):
        item = {"id": "w", "url": "/assets/output/work_00.png", "original_name": "work_00.png", "created_at": 1}
        with patch.object(self.main, "probe_media_file", return_value=None):
            value = self.main.finalize_work_items([item])[0]
        self.assertEqual(value["resource_status"], "missing")
        self.assertNotIn("media_revision", value)

    def test_list_read_path_does_not_purge_canvas_trash(self):
        with patch.object(self.main, "cleanup_expired_canvas_trash", side_effect=AssertionError("读路径不应清理回收站")):
            self.main.canvas_assets_index()
            self.revision()
            self.main.list_generated_works_sync(limit=2)


if __name__ == "__main__":
    unittest.main()
