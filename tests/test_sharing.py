import os
import stat
import time
import unittest

from canvas_core.shared_media import SHARED_MEDIA_NAME
from canvas_core.sharing_service import SharingError
from canvas_core.sharing_snapshot import sanitize_canvas
from canvas_core.sharing_store import SharingStore, escape_like, normalize_text
from tests.sharing_fixtures import SharingEnvironment


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.env = SharingEnvironment()
        self.store = self.env.service.store

    def tearDown(self):
        self.env.close()

    def test_schema_is_idempotent_and_fts_enabled(self):
        self.assertTrue(self.store.fts_enabled)
        again = SharingStore(self.store.root)
        self.assertTrue(again.fts_enabled)
        again.close()

    def test_share_is_unique_per_owner_and_canvas(self):
        first, created = self.store.create_share("a", "甲", "c1", "标题")
        second, created_again = self.store.create_share("a", "甲", "c1", "标题")
        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertEqual(first["id"], second["id"])

    def test_cursor_pagination_is_stable_with_equal_timestamps(self):
        for index in range(25):
            share, _ = self.store.create_share("a", "甲", f"c{index}", f"项目{index}")
            self.store.commit_snapshot(share["id"], payload=b"x", resources=[], shas=[], title=f"项目{index}", cover_url="",
                                       node_count=1, image_count=0, video_count=0, content_hash="h", source_revision=1)
        self.store._connection.execute("UPDATE shared_projects SET updated_at=1000")
        seen, cursor = [], ""
        while True:
            page = self.store.list_projects(cursor=cursor, limit=10)
            seen += [item["id"] for item in page["items"]]
            cursor = page["next_cursor"]
            if not cursor:
                break
        self.assertEqual(len(seen), 25)
        self.assertEqual(len(set(seen)), 25)

    def test_search_short_long_and_special_characters(self):
        for index, title in enumerate(["连衣裙 春季", "男装 100%真丝", "a_b 测试", 'He said "hi"']):
            share, _ = self.store.create_share("a", "设计部小王", f"c{index}", title)
            self.store.commit_snapshot(share["id"], payload=b"x", resources=[], shas=[], title=title, cover_url="",
                                       node_count=1, image_count=0, video_count=0, content_hash="h", source_revision=1)
        titles = lambda query: sorted(item["title"] for item in self.store.list_projects(query=query)["items"])
        self.assertEqual(titles("连衣裙"), ["连衣裙 春季"])
        self.assertEqual(titles("裙"), ["连衣裙 春季"])
        self.assertEqual(titles("100%"), ["男装 100%真丝"])
        self.assertEqual(titles("a_b"), ["a_b 测试"])
        self.assertEqual(titles("_"), ["a_b 测试"])
        self.assertEqual(titles('said "hi"'), ['He said "hi"'])
        self.assertEqual(len(titles("设计部小王")), 4)
        self.assertEqual(titles("%"), ["男装 100%真丝"])

    def test_like_fallback_when_fts_unavailable(self):
        plain = SharingStore(self.env.root / "plain", use_fts=False)
        self.assertFalse(plain.fts_enabled)
        share, _ = plain.create_share("a", "甲", "c1", "连衣裙新款")
        plain.commit_snapshot(share["id"], payload=b"x", resources=[], shas=[], title="连衣裙新款", cover_url="",
                              node_count=1, image_count=0, video_count=0, content_hash="h", source_revision=1)
        self.assertEqual(len(plain.list_projects(query="连衣裙")["items"]), 1)
        self.assertEqual(len(plain.list_projects(query="不存在")["items"]), 0)
        plain.close()

    def test_normalization_matches_account_lookup_rules(self):
        self.assertEqual(normalize_text("ＡＢｃ  Ｄ"), "abc d")
        self.assertEqual(escape_like("50%_\\"), "50\\%\\_\\\\")

    def test_owner_name_change_refreshes_search(self):
        share, _ = self.store.create_share("a", "旧名", "c1", "标题")
        self.store.commit_snapshot(share["id"], payload=b"x", resources=[], shas=[], title="标题", cover_url="",
                                   node_count=1, image_count=0, video_count=0, content_hash="h", source_revision=1)
        self.assertEqual(len(self.store.list_projects(query="旧名")["items"]), 1)
        self.store.set_owner_name("a", "新名字")
        self.assertEqual(len(self.store.list_projects(query="旧名")["items"]), 0)
        self.assertEqual(len(self.store.list_projects(query="新名字")["items"]), 1)


class LegacyMigrationTests(unittest.TestCase):
    def test_v1_library_with_copied_media_migrates_and_stays_readable(self):
        import sqlite3
        from canvas_core.shared_media import SharedMedia
        env = SharingEnvironment()
        try:
            store = env.service.store
            share, _ = store.create_share("a", "甲", "c1", "旧共享")
            legacy_sha = "ab" * 32
            store.commit_snapshot(share["id"], payload=b"x", resources=[], shas=[legacy_sha], title="旧共享", cover_url="",
                                  node_count=1, image_count=0, video_count=0, content_hash="h", source_revision=7)
            store.add_media_object(file_id=legacy_sha, ext="png", kind="image", size=3)
            store.close()
            # 还原成 v1 结构：没有引用登记列，也没有 v2 迁移记录。
            raw = sqlite3.connect(store.path)
            for column in ("owner_id", "path", "mtime_ns"):
                raw.execute(f"ALTER TABLE media_objects DROP COLUMN {column}")
            raw.execute("DELETE FROM schema_migrations WHERE version=2")
            raw.commit(); raw.close()
            reopened = SharingStore(env.root / "sharing")
            row = reopened.media_object(legacy_sha)
            self.assertEqual((row["path"], row["owner_id"]), ("", ""))
            self.assertEqual(reopened.get_share(share["id"])["source_revision"], 0, "旧共享在下次补发时改为引用")
            # 旧内容寻址副本继续可读，直到补发后被回收。
            media = SharedMedia(env.root / "sharing", reopened)
            target = media.path_for(legacy_sha, "png")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"old")
            self.assertEqual(media.file_from_url(f"/shared-media/{legacy_sha}.png"), target)
            reopened.close()
        finally:
            env.service.store = SharingStore(env.root / "sharing-unused")
            env.close()


class SnapshotTests(unittest.TestCase):
    def test_sanitize_removes_secrets_paths_logs_and_pending(self):
        canvas = {
            "id": "x", "title": "t", "project": "p", "pinned": True, "logs": [1], "revision": 3,
            "nodes": [{
                "id": "n", "apiKey": "sk-1", "Authorization": "Bearer x", "max_tokens": 100, "source_path": "C:\\a\\b.png",
                "nested": {"password": "p", "cookie": "c", "keep": "ok", "file": "D:/secret/a.png"},
                "_pending": [{"canvasTaskId": "t1"}], "canvasTaskId": "t2",
            }],
            "connections": [],
        }
        cleaned = sanitize_canvas(canvas)
        for key in ("id", "project", "pinned", "logs", "revision"):
            self.assertNotIn(key, cleaned)
        node = cleaned["nodes"][0]
        self.assertNotIn("apiKey", node)
        self.assertNotIn("Authorization", node)
        self.assertNotIn("source_path", node)
        self.assertNotIn("canvasTaskId", node)
        self.assertEqual(node["max_tokens"], 100)
        self.assertEqual(node["_pending"], [])
        self.assertEqual(node["nested"], {"keep": "ok", "file": ""})
        self.assertEqual(canvas["nodes"][0]["apiKey"], "sk-1", "清洗不能修改原对象")


class PublishingTests(unittest.TestCase):
    def setUp(self):
        self.env = SharingEnvironment()
        self.service = self.env.service
        self.accounts = self.env.accounts
        self.service.start()

    def tearDown(self):
        self.env.close()

    def share(self, canvas_id="c1", owner="a", name="设计部小王"):
        share, _ = self.service.share_canvas(owner, name, canvas_id)
        self.assertTrue(self.service.wait_idle(5))
        return self.service.store.get_share(share["id"])

    def test_share_publishes_summary_with_reference_urls(self):
        self.env.canvas_with_image("a")
        share = self.share()
        self.assertEqual(share["status"], "active")
        self.assertEqual(share["revision"], 1)
        self.assertEqual((share["image_count"], share["video_count"], share["node_count"]), (1, 0, 1))
        self.assertRegex(share["cover_url"], r"^/shared-media/[0-9a-f]{32}\.png$")
        detail = self.service.project_detail(share["id"], "b")
        self.assertEqual(detail["resources"][0]["name"], "主图")
        self.assertEqual(detail["resources"][0]["url"], share["cover_url"])
    def test_shared_media_is_a_reference_not_a_copy(self):
        self.env.canvas_with_image("a", "c1", data=b"first-bytes")
        share = self.share()
        # 共享库里没有任何媒体副本：不额外占用磁盘。
        stored = [p for p in (self.env.root / "sharing" / "media").rglob("*") if p.is_file()]
        self.assertEqual(stored, [])
        original = self.accounts.directory("a") / "output" / "c1.png"
        served = self.service.media.file_from_url(share["cover_url"])
        self.assertEqual(os.path.realpath(served), os.path.realpath(original))
        # 作者原地更新后，读到的就是最新内容。
        original.write_bytes(b"updated-longer-bytes")
        self.assertEqual(self.service.media.file_from_url(share["cover_url"]).read_bytes(), b"updated-longer-bytes")
        # 原文件被删除后不再可读，且共享库不会“保留”一份。
        original.unlink()
        self.assertIsNone(self.service.media.file_from_url(share["cover_url"]))

    def test_unshared_media_is_unreadable_and_sweep_never_deletes_author_files(self):
        self.env.canvas_with_image("a", "c1", data=b"keep-me")
        share = self.share()
        original = self.accounts.directory("a") / "output" / "c1.png"
        cover = share["cover_url"]
        self.service.unshare(share["id"], "a")
        self.assertIsNone(self.service.media.file_from_url(cover), "取消共享后立即不可读")
        result = self.service.media.sweep(grace_ms=0, now=int(time.time() * 1000) + 10)
        self.assertEqual(result["removed"], 1)
        self.assertEqual(result["freed_bytes"], 0)
        self.assertEqual(original.read_bytes(), b"keep-me", "回收只删登记，不动作者的文件")

    def test_reads_are_limited_to_the_owner_media_roots(self):
        self.env.canvas_with_image("a")
        share = self.share()
        row = self.service.store.media_object(share["cover_url"].split("/")[-1].split(".")[0])
        outside = self.env.root / "outside.png"
        outside.write_bytes(b"secret")
        self.service.store._connection.execute("UPDATE media_objects SET path=? WHERE sha=?", (str(outside), row["sha"]))
        self.service.media._roots_cache.clear()
        self.assertIsNone(self.service.media.file_from_url(share["cover_url"]), "登记路径越出账号目录时拒绝读取")
    def test_registration_reuses_known_size_and_mtime(self):
        self.env.canvas_with_image("a", data=b"abc")
        path = self.accounts.directory("a") / "output" / "c1.png"
        first = self.service.media.register("a", path)
        calls = []
        import canvas_core.shared_media as shared_media
        original = shared_media.image_dimensions
        shared_media.image_dimensions = lambda target: calls.append(target) or original(target)
        try:
            again = self.service.media.register("a", path)
        finally:
            shared_media.image_dimensions = original
        self.assertEqual(first["url"], again["url"])
        self.assertEqual(calls, [], "大小和修改时间未变时不重复读取文件")
    def test_publish_reports_progress_and_ingests_in_parallel(self):
        nodes = []
        for index in range(12):
            url = self.accounts.write("a", f"output/p{index}.png", f"payload-{index}".encode() * 50)
            nodes.append({"id": f"n{index}", "type": "image", "url": url})
        self.accounts.put_canvas("a", {"id": "many", "title": "多图", "nodes": nodes, "connections": []})
        seen = []
        original = self.service._progress.__class__.__setitem__
        class Spy(dict):
            def __setitem__(self, key, value):
                seen.append(value)
                super().__setitem__(key, value)
        self.service._progress = Spy()
        self.service.share_canvas("a", "甲", "many")
        self.assertTrue(self.service.wait_idle(10))
        self.assertEqual(seen[0], (0, 12))
        self.assertEqual(seen[-1], (12, 12))
        self.assertEqual(self.service.progress_for("a"), {}, "发布结束后进度清除")
        self.assertEqual(self.service.store.find_share("a", "many")["image_count"], 12)

    def test_media_url_resolver_rejects_traversal_and_bad_names(self):
        media = self.service.media
        for bad in ("/shared-media/../sharing.db", "/shared-media/abc.png", "/shared-media/" + "a" * 64,
                    "/shared-media/" + "A" * 64 + ".png", "/assets/x.png", "http://evil.example/shared-media/" + "a" * 64 + ".png",
                    "/shared-media/" + "a" * 64 + ".png/../x"):
            self.assertIsNone(media.file_from_url(bad), bad)
        self.assertTrue(SHARED_MEDIA_NAME.fullmatch("a" * 64 + ".png"))

    def test_burst_of_saves_coalesces_into_one_publish(self):
        self.env.canvas_with_image("a")
        self.share()
        before = self.service.store.get_share(self.service.store.find_share("a", "c1")["id"])["revision"]
        for index in range(8):
            canvas = self.accounts.canvases["a"]["c1"]
            canvas["nodes"].append({"id": f"extra{index}", "type": "text", "text": str(index)})
            self.accounts.put_canvas("a", canvas)
            self.service.notify_canvas_saved("a", "c1")
        self.assertTrue(self.service.wait_idle(5))
        after = self.service.store.find_share("a", "c1")
        self.assertEqual(after["revision"], before + 1)
        self.assertEqual(after["node_count"], 9)

    def test_unchanged_content_is_not_republished(self):
        self.env.canvas_with_image("a")
        share = self.share()
        # touch：画布 revision 变化但内容不变
        self.accounts.put_canvas("a", self.accounts.canvases["a"]["c1"])
        self.service.notify_canvas_saved("a", "c1")
        self.assertTrue(self.service.wait_idle(5))
        after = self.service.store.get_share(share["id"])
        self.assertEqual(after["revision"], share["revision"])
        self.assertEqual(after["source_revision"], self.accounts.canvases["a"]["c1"]["revision"])

    def test_overwriting_same_file_republishes_and_keeps_the_same_url(self):
        self.env.canvas_with_image("a", data=b"version-one")
        share = self.share()
        time.sleep(0.02)
        self.accounts.write("a", "output/c1.png", b"version-two-longer")
        self.accounts.put_canvas("a", self.accounts.canvases["a"]["c1"])
        self.service.notify_canvas_saved("a", "c1")
        self.assertTrue(self.service.wait_idle(5))
        after = self.service.store.get_share(share["id"])
        self.assertEqual(after["revision"], share["revision"] + 1)
        self.assertEqual(after["cover_url"], share["cover_url"], "引用 URL 不随内容变化")
        self.assertEqual(self.service.media.file_from_url(after["cover_url"]).read_bytes(), b"version-two-longer")
    def test_save_hook_is_cheap_and_ignores_unshared_canvases(self):
        self.env.canvas_with_image("a")
        started = time.perf_counter()
        for _ in range(2000):
            self.service.notify_canvas_saved("a", "not-shared")
        self.assertLess(time.perf_counter() - started, 0.2)
        self.assertEqual(self.service._queue, {})

    def test_failed_publish_keeps_old_snapshot_and_retries(self):
        self.env.canvas_with_image("a")
        share = self.share()
        calls = {"count": 0}
        original = self.service.publish

        def flaky(owner, canvas):
            calls["count"] += 1
            if calls["count"] == 1:
                raise RuntimeError("磁盘暂时不可用")
            return original(owner, canvas)
        self.service.publish = flaky
        canvas = self.accounts.canvases["a"]["c1"]
        canvas["nodes"].append({"id": "n2", "type": "text", "text": "新增"})
        self.accounts.put_canvas("a", canvas)
        self.service.notify_canvas_saved("a", "c1")
        deadline = time.time() + 5
        while time.time() < deadline and calls["count"] < 2:
            time.sleep(0.02)
        self.assertTrue(self.service.wait_idle(5))
        self.assertGreaterEqual(calls["count"], 2)
        after = self.service.store.get_share(share["id"])
        self.assertEqual(after["status"], "active")
        self.assertEqual(after["node_count"], 2)
        self.assertTrue(self.service.store.get_snapshot(share["id"]))

    def test_trash_restore_and_purge_lifecycle(self):
        self.env.canvas_with_image("a")
        share = self.share()
        canvas = self.accounts.canvases["a"]["c1"]
        canvas["deleted_at"] = 123
        self.accounts.put_canvas("a", canvas)
        self.service.notify_canvas_saved("a", "c1", deleted=True)
        self.assertEqual(self.service.store.get_share(share["id"])["status"], "paused")
        self.assertEqual(self.service.store.list_projects(viewer_id="b")["items"], [])
        self.assertEqual(len(self.service.store.list_projects(viewer_id="a", mine=True)["items"]), 1)
        canvas.pop("deleted_at")
        self.accounts.put_canvas("a", canvas)
        self.service.notify_canvas_saved("a", "c1")
        self.assertTrue(self.service.wait_idle(5))
        self.assertEqual(self.service.store.get_share(share["id"])["status"], "active")
        self.service.notify_purged("a", "c1")
        self.assertIsNone(self.service.store.get_share(share["id"]))
        self.assertFalse(self.service.is_shared("a", "c1"))

    def test_account_disable_rename_and_removal(self):
        self.env.canvas_with_image("a")
        share = self.share()
        self.service.account_changed("a", disabled=True)
        self.assertEqual(self.service.store.list_projects(viewer_id="b")["items"], [])
        with self.assertRaises(SharingError):
            self.service.project_detail(share["id"], "b")
        self.service.account_changed("a", disabled=False, name="新名字")
        self.assertEqual(self.service.store.list_projects(viewer_id="b", query="新名字")["items"][0]["owner_name"], "新名字")
        self.service.account_removed("a")
        self.assertEqual(self.service.store.list_projects(viewer_id="b")["items"], [])

    def test_title_change_is_light_update(self):
        self.env.canvas_with_image("a")
        share = self.share()
        self.service.notify_title("a", "c1", "全新标题")
        after = self.service.store.get_share(share["id"])
        self.assertEqual((after["title"], after["revision"]), ("全新标题", share["revision"]))
        self.assertEqual(len(self.service.store.list_projects(query="全新标题")["items"]), 1)

    def test_permissions_for_unshare(self):
        self.env.canvas_with_image("a")
        share = self.share()
        with self.assertRaises(SharingError) as denied:
            self.service.unshare(share["id"], "b")
        self.assertEqual(denied.exception.status_code, 403)
        self.assertTrue(self.service.unshare(share["id"], "admin", is_admin=True))
        self.assertIsNone(self.service.store.get_share(share["id"]))

    def test_share_limit_and_missing_canvas(self):
        with self.assertRaises(SharingError) as missing:
            self.service.share_canvas("a", "甲", "nope")
        self.assertEqual(missing.exception.status_code, 404)

    def test_skipped_resources_are_reported(self):
        self.env.canvas_with_image("a")
        self.service.media  # 触发构造
        from canvas_core import sharing_snapshot
        original = sharing_snapshot.MAX_RESOURCE_BYTES
        try:
            sharing_snapshot.build_snapshot.__kwdefaults__["max_resource_bytes"] = 3
            share = self.share()
        finally:
            sharing_snapshot.build_snapshot.__kwdefaults__["max_resource_bytes"] = original
        self.assertEqual(share["skipped_count"], 1)
        self.assertEqual(share["cover_url"], "")

    def test_reconcile_republishes_lagging_share_after_restart(self):
        self.env.canvas_with_image("a")
        share = self.share()
        canvas = self.accounts.canvases["a"]["c1"]
        canvas["nodes"].append({"id": "n2", "type": "text", "text": "离线编辑"})
        self.accounts.put_canvas("a", canvas)  # 没有通知：模拟退出时错过发布
        self.assertEqual(self.service.reconcile(), 1)
        self.assertTrue(self.service.wait_idle(5))
        self.assertEqual(self.service.store.get_share(share["id"])["node_count"], 2)


class ForkTests(unittest.TestCase):
    def setUp(self):
        self.env = SharingEnvironment()
        self.service = self.env.service
        self.accounts = self.env.accounts
        self.service.start()
        self.env.canvas_with_image("a")
        share, _ = self.service.share_canvas("a", "甲", "c1")
        self.assertTrue(self.service.wait_idle(5))
        self.share_id = share["id"]

    def tearDown(self):
        self.env.close()

    def test_fork_creates_independent_copy_in_receiver_account(self):
        result = self.service.fork(self.share_id, "b", "乙")
        canvas = result["canvas"]
        url = canvas["nodes"][0]["url"]
        self.assertTrue(url.startswith("/assets/input/shared/"))
        self.assertNotIn("/shared-media/", str(canvas))
        self.assertTrue((self.accounts.directory("b") / url[len("/assets/"):]).is_file())
        self.assertEqual(canvas["forked_from"]["owner_name"], "甲")
        self.assertEqual(canvas["title"], "夏季新品")
        self.assertNotEqual(canvas["id"], "c1")
        self.assertEqual(self.service.store.get_share(self.share_id)["fork_count"], 1)
        self.assertIn(canvas["id"], self.service.store.fork_status("b"))

    def test_fork_survives_unshare_and_recycling(self):
        canvas = self.service.fork(self.share_id, "b", "乙")["canvas"]
        self.service.unshare(self.share_id, "a")
        self.service.media.sweep(grace_ms=0, now=int(time.time() * 1000) + 10)
        url = canvas["nodes"][0]["url"]
        self.assertTrue((self.accounts.directory("b") / url[len("/assets/"):]).is_file())
        self.assertEqual(self.service.store.media_usage()["objects"], 0)

    def test_editing_fork_does_not_change_snapshot(self):
        canvas = self.service.fork(self.share_id, "b", "乙")["canvas"]
        canvas["nodes"].append({"id": "mine", "type": "text"})
        self.accounts.put_canvas("b", canvas)
        detail = self.service.project_detail(self.share_id, "a")
        self.assertEqual(detail["share"]["node_count"], 1)

    def test_second_fork_reuses_files_and_titles_do_not_collide(self):
        first = self.service.fork(self.share_id, "b", "乙")["canvas"]
        self.service._fork_active.clear()
        self.service._fork_times.clear()
        second = self.service.fork(self.share_id, "b", "乙")["canvas"]
        self.assertEqual(first["nodes"][0]["url"], second["nodes"][0]["url"])
        self.assertNotEqual(first["title"], second["title"])
        self.assertIn("副本", second["title"])
        files = list((self.accounts.directory("b") / "input" / "shared").glob("*"))
        self.assertEqual(len(files), 1)

    def test_fork_rate_and_concurrency_limits(self):
        self.service._begin_fork("b")
        with self.assertRaises(SharingError) as busy:
            self.service.fork(self.share_id, "b", "乙")
        self.assertEqual(busy.exception.status_code, 429)
        self.service._end_fork("b")
        for _ in range(10):
            self.service._begin_fork("c")
            self.service._end_fork("c")
        with self.assertRaises(SharingError):
            self.service.fork(self.share_id, "c", "丙")

    def test_hidden_share_cannot_be_forked_by_others(self):
        self.service.account_changed("a", disabled=True)
        with self.assertRaises(SharingError) as hidden:
            self.service.fork(self.share_id, "b", "乙")
        self.assertEqual(hidden.exception.status_code, 404)

    def test_large_fork_runs_in_background_when_files_must_be_copied(self):
        import canvas_core.sharing_service as sharing_service
        self.env.close()
        self.env = SharingEnvironment(background_fork_bytes=1)
        self.service, self.accounts = self.env.service, self.env.accounts
        self.service.start()
        self.env.canvas_with_image("a")
        share, _ = self.service.share_canvas("a", "甲", "c1")
        self.assertTrue(self.service.wait_idle(5))
        original = sharing_service.same_volume
        sharing_service.same_volume = lambda *args: False  # 跨磁盘无法硬链接，只能复制
        try:
            result = self.service.fork(share["id"], "b", "乙")
        finally:
            sharing_service.same_volume = original
        self.assertIn("task_id", result)
        deadline = time.time() + 5
        job = {}
        while time.time() < deadline:
            job = self.service.fork_job(result["task_id"], "b")
            if job["status"] != "running":
                break
            time.sleep(0.02)
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["canvas"]["forked_from"]["share_id"], share["id"])
        with self.assertRaises(SharingError):
            self.service.fork_job(result["task_id"], "c")

    def test_fork_hardlinks_files_so_no_extra_disk_is_used(self):
        result = self.service.fork(self.share_id, "b", "乙")
        url = result["canvas"]["nodes"][0]["url"]
        received = self.accounts.directory("b") / url[len("/assets/"):]
        original = self.accounts.directory("a") / "output" / "c1.png"
        self.assertTrue(os.path.samefile(received, original), "同一磁盘上是硬链接，不占额外空间")
        # 作者原地更新文件，接收者副本里的同一文件随之是最新的。
        original.write_bytes(b"newer-content")
        self.assertEqual(received.read_bytes(), b"newer-content")

    def test_fork_takes_the_latest_saved_canvas_without_waiting_for_publish(self):
        canvas = self.accounts.canvases["a"]["c1"]
        canvas["nodes"].append({"id": "n2", "type": "text", "text": "刚保存、尚未发布"})
        self.accounts.put_canvas("a", canvas)   # 不通知发布器：模拟保存后立刻被拉取
        copy = self.service.fork(self.share_id, "b", "乙")["canvas"]
        self.assertEqual([node["id"] for node in copy["nodes"]], ["n1", "n2"])
        self.assertEqual(self.service.store.get_share(self.share_id)["node_count"], 2, "读取时顺带刷新了摘要")

    def test_fork_relinks_when_author_replaces_the_file(self):
        first = self.service.fork(self.share_id, "b", "乙")["canvas"]
        self.service._fork_active.clear()
        self.service._fork_times.clear()
        original = self.accounts.directory("a") / "output" / "c1.png"
        replacement = original.with_name("c1.tmp")
        replacement.write_bytes(b"replaced-by-new-file")
        os.replace(replacement, original)   # 新 inode：旧硬链接不再指向作者当前文件
        second = self.service.fork(self.share_id, "b", "乙")["canvas"]
        received = self.accounts.directory("b") / second["nodes"][0]["url"][len("/assets/"):]
        self.assertEqual(received.read_bytes(), b"replaced-by-new-file")
        self.assertEqual(first["nodes"][0]["url"], second["nodes"][0]["url"])

class WorksAndSearchTests(unittest.TestCase):
    def setUp(self):
        self.env = SharingEnvironment()
        self.service = self.env.service
        self.accounts = self.env.accounts
        self.service.start()

    def tearDown(self):
        self.env.close()

    def test_share_unshare_and_import_work(self):
        url = self.accounts.write("a", "output/pic.png", b"png-bytes")
        work, created = self.service.share_work("a", "甲", url, name="封面", source_canvas_title="夏季")
        again, created_again = self.service.share_work("a", "甲", url + "?rev=2")
        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertEqual(work["id"], again["id"])
        self.assertEqual(work["kind"], "image")
        self.assertEqual(list(self.service.store.work_keys("a")), [url])
        listed = self.service.store.list_works(viewer_id="b", kind="image")["items"]
        self.assertEqual([item["name"] for item in listed], ["封面"])
        self.assertEqual(self.service.store.list_works(viewer_id="b", kind="video")["items"], [])
        imported = self.service.import_work(work["id"], "b")
        self.assertTrue(imported["url"].startswith("/assets/input/shared/"))
        with self.assertRaises(SharingError) as denied:
            self.service.unshare_work(work["id"], "b")
        self.assertEqual(denied.exception.status_code, 403)
        self.assertTrue(self.service.unshare_work(work["id"], "a"))
        self.assertEqual(self.service.store.list_works(viewer_id="b")["items"], [])

    def test_non_media_and_foreign_paths_are_rejected(self):
        url = self.accounts.write("a", "output/data.json", b"{}")
        with self.assertRaises(SharingError):
            self.service.share_work("a", "甲", url)
        with self.assertRaises(SharingError):
            self.service.share_work("a", "甲", "/assets/../secret.png")
        other = self.accounts.write("b", "output/b.png", b"b-image")
        with self.assertRaises(SharingError):
            self.service.share_work("a", "甲", other.replace("b.png", "missing.png"))

    def test_search_partitions_owner_and_at_syntax(self):
        self.env.canvas_with_image("a", "c1", "连衣裙春季款")
        self.env.canvas_with_image("b", "c2", "裙子手稿", data=b"other")
        self.service.share_canvas("a", "设计部小王", "c1")
        self.service.share_canvas("b", "小李", "c2")
        self.assertTrue(self.service.wait_idle(5))
        personal = lambda text, limit: [{"id": "mine", "title": text}]
        result = self.service.search("b", "裙", personal=personal)
        self.assertEqual(len(result["shared"]), 2)
        self.assertEqual(result["personal"][0]["id"], "mine")
        by_owner = self.service.search("b", "设计部小王", personal=personal)
        self.assertEqual([item["title"] for item in by_owner["shared"]], ["连衣裙春季款"])
        self.assertEqual(by_owner["owners"][0]["count"], 1)
        at = self.service.search("b", "@设计部小王", personal=personal)
        self.assertEqual(at["personal"], [])
        self.assertEqual([item["title"] for item in at["shared"]], ["连衣裙春季款"])
        self.assertEqual(self.service.search("b", "@不存在")["shared"], [])
        self.assertEqual(self.service.search("b", "")["shared"], [])


class MediaSweepTests(unittest.TestCase):
    def test_orphan_grace_and_lease(self):
        env = SharingEnvironment()
        try:
            env.service.start()
            env.canvas_with_image("a")
            share, _ = env.service.share_canvas("a", "甲", "c1")
            env.service.wait_idle(5)
            sha = share_sha = env.service.store.get_share(share["id"])["cover_url"].split("/")[-1].split(".")[0]
            env.service.unshare(share["id"], "a")
            now = int(time.time() * 1000)
            self.assertEqual(env.service.media.sweep(now=now)["removed"], 0, "宽限期内不回收")
            with env.service.media.lease([sha]):
                self.assertEqual(env.service.media.sweep(grace_ms=0, now=now + 5)["removed"], 0, "租约中不回收")
            self.assertEqual(env.service.media.sweep(grace_ms=0, now=now + 10)["removed"], 1)
            self.assertIsNone(env.service.store.media_object(share_sha))
        finally:
            env.close()


if __name__ == "__main__":
    unittest.main()
