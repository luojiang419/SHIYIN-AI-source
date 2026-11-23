import asyncio
import base64
import io
import os
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from canvas_core.database import CanvasDatabase, _history_images
from starlette.requests import Request


class WorksFrontendContractTests(unittest.TestCase):
    def test_history_index_collects_image_items_without_duplicate_urls(self):
        self.assertEqual(_history_images({"images": ["/output/a.png"], "image_items": [
            {"url": "/output/a.png"}, {"url": "/output/b.png"}]}),
            ["/output/a.png", "/output/b.png"])

    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parent.parent
        cls.index = (root / "static" / "index.html").read_text(encoding="utf-8")
        cls.ecommerce = (root / "static" / "ecommerce.html").read_text(encoding="utf-8")
        cls.works = (root / "static" / "works.html").read_text(encoding="utf-8")
        cls.works_js = (root / "static" / "js" / "works.js").read_text(encoding="utf-8")
        cls.works_css = (root / "static" / "css" / "works.css").read_text(encoding="utf-8")
        cls.main_source = (root / "main.py").read_text(encoding="utf-8")
        cls.compare_js = (root / "static" / "js" / "compare-viewer.js").read_text(encoding="utf-8")

    def test_atlas_gallery_download_sets_png_filename(self):
        atlas_js = (Path(__file__).resolve().parent.parent / "static" / "atlas" / "ai.js").read_text(encoding="utf-8")
        self.assertIn("a.download=`atlas-${job.job_id}-final.png`", atlas_js)

    def test_works_navigation_is_directly_below_asset_library(self):
        asset = self.index.index("switchUI(this, 'asset-manager')")
        works = self.index.index("switchUI(this, 'works')")
        self.assertLess(asset, works)
        self.assertIn('id="frame-works"', self.index)
        self.assertIn("'works'", self.index)

    def test_works_supports_shift_drag_selection_and_batch_action_toolbar(self):
        self.assertIn('id="worksSelectionActions"', self.works)
        self.assertIn('id="worksBatchFavorite"', self.works)
        self.assertIn('id="worksBatchDelete"', self.works)
        self.assertIn('id="worksBatchTrash"', self.works)
        self.assertIn('id="worksSelectionModeToggle"', self.works)
        self.assertIn("state.selectedIds", self.works_js)
        self.assertIn("selectionMode:false", self.works_js)
        self.assertIn('data-select-work="${escapeHtml(item.id)}"', self.works_js)
        self.assertIn("state.selectionMode || state.shiftPressed || event.shiftKey", self.works_js)
        self.assertIn("el.worksGrid?.classList.toggle('selection-mode',state.selectionMode)", self.works_js)
        self.assertIn("function syncSelectionVisuals()", self.works_js)
        self.assertIn("drag.raf=requestAnimationFrame", self.works_js)
        self.assertNotIn("state.selectedIds=selected;\n        renderVirtual(true);", self.works_js)
        self.assertIn("el.worksGrid.addEventListener('mousedown',beginSelectionDrag)", self.works_js)
        self.assertIn("fetchJson('/api/works/batch'", self.works_js)
        self.assertIn("class=\"works-card ${item.trashed?'trashed':''} ${selected?'selected':''}\"", self.works_js)
        self.assertIn(".works-grid.selection-mode .works-card-checkbox", self.works_css)
        self.assertIn(".works-selection-rect", self.works_css)

    def test_works_has_all_and_favorite_tabs_with_persistent_api(self):
        self.assertIn('data-tab="all"', self.works)
        self.assertIn('data-tab="favorite"', self.works)
        self.assertIn('data-tab="trash"', self.works)
        self.assertIn("const PAGE_LIMIT = 120", self.works_js)
        self.assertIn("new URLSearchParams({limit:String(PAGE_LIMIT),include_trashed:state.tab === 'trash' ? 'true' : 'false'})", self.works_js)
        self.assertIn("params.set('cursor', cursor)", self.works_js)
        self.assertIn("state.nextCursor = data.next_cursor || ''", self.works_js)
        self.assertIn("/favorite`,{method:'PUT'", self.works_js)
        self.assertIn("/metadata`,{method:'PUT'", self.works_js)
        self.assertIn("function renderVirtual(force=false)", self.works_js)
        self.assertIn('id="worksQuickCompare"', self.works)
        self.assertIn('id="worksDownloadAll"', self.works)
        self.assertIn('id="worksClearAll"', self.works)
        self.assertIn('id="compareTargetFile"', self.works)

    def test_compare_viewer_supports_fullscreen_wheel_zoom_and_middle_pan(self):
        self.assertIn("event.button === 1", self.compare_js)
        self.assertIn("addEventListener('wheel'", self.compare_js)
        self.assertIn("clamp(value,1,8)", self.compare_js)
        self.assertIn("requestFullscreen", self.compare_js)
        self.assertIn("data-compare-fullscreen", self.works)
        self.assertIn("compareBaseFile", self.works)

    def test_download_uses_attachment_proxy_and_enterprise_name(self):
        self.assertIn('data-download-work="${escapeHtml(item.id)}"', self.works_js)
        self.assertIn("/api/download-output?url=${encodeURIComponent(work.url)}&name=${encodeURIComponent(name)}", self.works_js)
        self.assertIn("function workDownloadName(work)", self.works_js)
        self.assertIn("SHIYIN-${padSequence(work?.download_sequence || 1)}-${workDatePart(work)}${extensionFromWork(work)}", self.works_js)
        self.assertIn("if(/\\.(jpg|jpeg)_x$/i.test(source)) return '.jpg';", self.works_js)
        self.assertIn("work?.download_name", self.works_js)
        self.assertIn("desktop.download.finished", self.works_js)
        self.assertNotIn('<a href="${escapeHtml(item.url)}" download=', self.works_js)

    def test_rename_action_is_replaced_by_open_directory_and_bulk_download(self):
        self.assertNotIn("worksRenameDialog", self.works + self.works_js)
        self.assertNotIn("data-rename-work", self.works_js)
        self.assertIn("data-reveal-work", self.works_js)
        self.assertIn("/api/works/${encodeURIComponent(work.id)}/reveal", self.works_js)
        self.assertIn("fetchJson('/api/works/download-all')", self.works_js)
        self.assertIn("window.ShiyinQuickSave.saveAll(payload.items || [])", self.works_js)
        self.assertIn("fetchJson('/api/works',{method:'DELETE'})", self.works_js)
        self.assertIn("works-download-all", self.works_css)
        self.assertIn("works-danger-button", self.works_css)

    def test_batch_delete_action_contract_is_real_delete_and_trash_is_separate(self):
        self.assertIn('@app.post("/api/works/batch")', self.main_source)
        self.assertIn('action not in {"favorite", "trash", "delete"}', self.main_source)
        self.assertIn('_delete_selected_work_files(works)', self.main_source)
        self.assertIn('os.remove(path)', self.main_source)
        self.assertIn('update_work_metadata(str(work["id"]), trashed=True)', self.main_source)

    def test_batch_actions_keep_list_visible_and_apply_optimistic_state(self):
        self.assertIn("batchBusy:false", self.works_js)
        self.assertIn("正在${state.batchBusyAction || '处理'} ${count} 项…", self.works_js)
        self.assertIn("state.works=state.works.filter(item=>!selectedSet.has(item.id))", self.works_js)
        self.assertIn("state.total=Math.max(0,state.total-removedCount)", self.works_js)
        self.assertNotIn("await loadWorks({reset:true});", self.works_js)

    def test_work_card_actions_remain_visible_in_dense_grids(self):
        self.assertIn("display:block", self.works_css)
        self.assertIn(".works-virtual-spacer", self.works_css)
        self.assertIn("position:absolute;width:${metrics.cardWidth}px", self.works_js)
        self.assertIn("padding:1px 4px 84px 1px", self.works_css)
        self.assertIn(".works-card { position:relative; min-width:0; min-height:334px; display:grid; grid-template-rows:auto minmax(164px,auto)", self.works_css)
        self.assertIn(".works-card-media { position:relative; width:100%; aspect-ratio:4/3; display:block", self.works_css)
        self.assertIn(".works-card-body { min-height:164px; display:flex; flex-direction:column", self.works_css)
        self.assertIn(".works-card-actions { flex:0 0 auto; display:grid", self.works_css)
        self.assertIn("margin-top:auto; padding-top:11px", self.works_css)
        self.assertIn(".works-card { min-height:286px; grid-template-rows:auto minmax(154px,auto); }", self.works_css)

    def test_ecommerce_no_longer_exposes_preview_publish_switch(self):
        self.assertNotIn('id="modeToggle"', self.ecommerce)
        self.assertNotIn("快速预览", self.ecommerce)
        self.assertNotIn("上架品质", self.ecommerce)
        self.assertIn("compare-viewer.js", self.ecommerce)


class WorksBackendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main = main

    def test_atlas_result_joins_global_works_and_library_state_is_shared(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as root:
            data_root = Path(root) / "atlas"
            job_id = "a1b2c3d4e5f6"
            job_dir = data_root / "jobs" / job_id
            job_dir.mkdir(parents=True)
            Image.new("RGB", (8, 8), "red").save(job_dir / "final.png")
            Image.new("RGB", (8, 8), "blue").save(job_dir / "original.png")
            (job_dir / "submission.json").write_text('{"document":{"width":8,"height":8}}', encoding="utf-8")
            (job_dir / "job.json").write_text(
                '{"job_id":"a1b2c3d4e5f6","status":"completed","mode":"quick","created_at":100,"groups":[]}',
                encoding="utf-8",
            )
            database = CanvasDatabase(Path(root) / "canvas.db")
            database.initialize()
            with (
                patch.object(self.main, "DATABASE", database),
                patch.object(self.main, "all_generated_works", return_value=[]),
                patch.object(self.main, "canvas_generated_work_items", return_value=[]),
                patch.object(self.main.atlas_edit_jobs, "data_root", return_value=data_root),
                patch.object(self.main.atlas_edit_jobs, "url", side_effect=lambda p: "/api/atlas/artifacts/" + p.relative_to(data_root).as_posix()),
                patch.object(self.main, "publish_entity_changed"),
            ):
                self.main.WORKS_SNAPSHOT_CACHE.clear()
                listed = self.main.list_generated_works_sync()
                self.assertEqual(listed["total"], 1)
                work = listed["works"][0]
                self.assertEqual(work["id"], f"atlas-{job_id}")
                self.assertEqual(work["kind"], "atlas")
                self.assertEqual(work["resource_status"], "local")
                self.assertTrue(work["download_name"].endswith(".png"))
                self.assertEqual(self.main.work_local_file_path(work), str(job_dir / "final.png"))

                saved, _ = self.main.update_work_metadata(work["id"], favorite=True, trashed=True)
                self.assertTrue(saved["favorite"])
                self.assertTrue(saved["trashed"])
                self.assertEqual(self.main.list_generated_works_sync()["total"], 0)
                self.assertEqual(self.main.list_generated_works_sync(trashed_only=True)["total"], 1)
                job = self.main.atlas_edit_jobs.read(job_dir / "job.json")
                self.assertTrue(job["favorite"])
                self.assertTrue(job["trashed_at"])

                self.main.update_work_metadata(work["id"], trashed=False)
                self.assertEqual(self.main.list_generated_works_sync()["total"], 1)
                response = self.main.download_output(
                    Request({"type": "http", "method": "GET", "path": "/api/download-output", "headers": []}),
                    work["url"], "atlas-result.png",
                )
                self.assertEqual(Path(response.path), job_dir / "final.png")
                self.assertIn("atlas-result.png", response.headers["content-disposition"])
                deleted = self.main._delete_selected_work_files([work])
                self.assertTrue(deleted["success"])
                self.assertFalse(job_dir.exists())
                self.assertEqual(self.main.list_generated_works_sync()["total"], 0)

    def test_trash_filter_is_applied_before_pagination(self):
        items = [{"id": str(i), "created_at": i, "trashed": i % 2 == 0} for i in range(8)]
        with patch.object(self.main.WORKS_SNAPSHOT_CACHE, "get", return_value=items):
            normal = self.main.list_generated_works_sync(limit=2)
            trash = self.main.list_generated_works_sync(limit=2, trashed_only=True)
            next_page = self.main.list_generated_works_sync(limit=2, trashed_only=True, cursor=trash["next_cursor"])
        self.assertEqual(normal["total"], 4)
        self.assertTrue(all(not w["trashed"] for w in normal["works"]))
        self.assertEqual(trash["total"], 4)
        self.assertTrue(all(w["trashed"] for w in trash["works"] + next_page["works"]))
        self.assertEqual(len({w["id"] for w in trash["works"] + next_page["works"]}), 4)
        self.assertEqual(next_page["next_cursor"], "")

    def test_work_metadata_overrides_name_and_keeps_soft_trash_recoverable(self):
        record = {
            "_history_id": "history-1",
            "type": "ecommerce",
            "timestamp": 10,
            "images": ["/output/result.png"],
            "image_items": [{"width": 1200, "height": 1600}],
            "inputs": [{"role": "source", "url": "/input/source.png"}],
        }
        work_id = self.main.work_item_id("history-1", 0, "/output/result.png")
        works = self.main.generated_work_items([record], {
            work_id: {"name": "主图 A", "favorite": True, "trashed": True, "trashed_at": 12},
        })
        self.assertEqual(works[0]["name"], "主图 A")
        self.assertEqual(works[0]["original_name"], "result.png")
        self.assertTrue(works[0]["favorite"])
        self.assertTrue(works[0]["trashed"])
        self.assertEqual(works[0]["url"], "/output/result.png")
        self.assertRegex(works[0]["download_name"], r"^SHIYIN-000001-\d{8}\.png$")
        self.assertEqual(works[0]["download_sequence"], 1)

    def test_default_work_name_uses_enterprise_name_instead_of_random_source_name(self):
        record = {
            "_history_id": "history-1",
            "type": "ecommerce",
            "timestamp": 10,
            "images": ["/assets/output/ecommerce_0205d638aa.png"],
        }
        works = self.main.generated_work_items([record], {})
        self.assertRegex(works[0]["name"], r"^SHIYIN-000001-\d{8}\.png$")
        self.assertEqual(works[0]["original_name"], "ecommerce_0205d638aa.png")

    def test_generated_asset_route_maps_output_url_to_generated_directory(self):
        with tempfile.TemporaryDirectory() as root:
            media = Path(root) / "media"
            generated = media / "generated"
            generated.mkdir(parents=True)
            image = generated / "history.png"
            image.write_bytes(b"history-image")
            with patch.object(self.main, "DATA_LAYOUT", SimpleNamespace(media=media)):
                response = self.main.account_asset_file("output/history.png")
        self.assertEqual(Path(response.path), image)

    def test_works_api_normalizes_legacy_loopback_media_urls(self):
        works = self.main.finalize_work_items([{
            "id": "legacy-work",
            "name": "legacy.png",
            "original_name": "legacy.png",
            "url": "http://localhost:3000/assets/output/legacy.png?old=1",
            "source_url": "http://127.0.0.1:3000/assets/input/source.png",
            "references": [{"url": "http://localhost:3000/assets/uploads/ref.png"}],
            "created_at": 10,
        }])
        self.assertEqual(works[0]["url"], "/assets/output/legacy.png?old=1")
        self.assertEqual(works[0]["source_url"], "/assets/input/source.png")
        self.assertEqual(works[0]["references"][0]["url"], "/assets/uploads/ref.png")
    def test_works_list_snapshot_omits_inline_reference_payloads(self):
        inline = "data:image/png;base64," + "A" * 4096
        item = {"id": "w1", "references": [{"url": "/assets/input/ref.png"}, {"url": inline, "name": "garment.png"}]}
        with patch.object(self.main, "all_works_with_canvas", return_value=[item]):
            works = self.main.works_list_snapshot()
        self.assertEqual(works[0]["references"], [{"url": "/assets/input/ref.png"}])
        self.assertEqual(works[0]["references_omitted"], 1)
        self.assertNotIn("data:", repr(works))

    def test_save_ai_image_to_output_can_use_enterprise_filename_sequence(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / "output"
            output.mkdir()
            (output / "SHIYIN-000004-20260722.png").write_bytes(b"old")
            from PIL import Image
            image_bytes = io.BytesIO()
            Image.new('RGB', (4, 4)).save(image_bytes, format='PNG')
            payload = {
                "type": "b64",
                "value": base64.b64encode(image_bytes.getvalue()).decode("ascii"),
                "mime_type": "image/png",
            }
            with patch.object(self.main, "OUTPUT_OUTPUT_DIR", str(output)):
                url = asyncio.run(self.main.save_ai_image_to_output(
                    payload,
                    prefix="ecommerce_",
                    enterprise_filename=True,
                ))
            self.assertRegex(url, r"^/assets/output/SHIYIN-000005-\d{8}\.png$")
            self.assertTrue((output / Path(url).name).exists())

    def test_jpg_x_is_normalized_to_jpg_for_work_names_and_media_response(self):
        work = {
            "url": "/assets/output/source.jpg_x",
            "original_name": "source.jpg_x",
            "created_at": 0,
        }
        self.assertTrue(self.main.looks_like_generated_image_url(work["url"]))
        self.assertEqual(self.main.work_file_extension(work), ".jpg")
        self.assertTrue(self.main.work_download_name(work, 1).endswith(".jpg"))
        self.assertEqual(self.main.content_type_for_path("source.jpg_x"), "image/jpeg")

    def test_works_api_hides_trash_by_default_and_can_include_it(self):
        with tempfile.TemporaryDirectory() as root:
            database = CanvasDatabase(Path(root) / "canvas.db")
            database.initialize()
            database.prepend_history({"id": "active-history", "type": "ecommerce", "timestamp": 20, "images": ["/output/active.png"]})
            database.prepend_history({"id": "trash-history", "type": "ecommerce", "timestamp": 10, "images": ["/output/trash.png"]})
            work_id = self.main.work_item_id("trash-history", 0, "/output/trash.png")
            database.put_document("works", "metadata", {work_id: {"trashed": True, "updated_at": 30, "trashed_at": 30}})
            database.rebuild_work_items({work_id: {"trashed": True, "updated_at": 30, "trashed_at": 30}})
            with patch.object(self.main, "DATABASE", database):
                visible = asyncio.run(self.main.list_generated_works(limit=100))
                complete = asyncio.run(self.main.list_generated_works(limit=100, include_trashed=True))
        self.assertEqual([item["history_id"] for item in visible["works"]], ["active-history"])
        self.assertEqual([item["history_id"] for item in complete["works"]], ["active-history", "trash-history"])

    def test_works_api_returns_cursor_pages_from_sqlite_index(self):
        with tempfile.TemporaryDirectory() as root:
            database = CanvasDatabase(Path(root) / "canvas.db")
            database.initialize()
            for index in range(5):
                database.prepend_history({
                    "id": f"history-{index}",
                    "type": "online",
                    "timestamp": 100 + index,
                    "prompt": f"prompt {index}",
                    "images": [f"/output/{index}.png"],
                }, limit=10)
            with patch.object(self.main, "DATABASE", database):
                first = asyncio.run(self.main.list_generated_works(limit=2))
                second = asyncio.run(self.main.list_generated_works(limit=2, cursor=first["next_cursor"]))
        self.assertEqual(first["total"], 5)
        self.assertEqual([item["history_id"] for item in first["works"]], ["history-4", "history-3"])
        self.assertTrue(first["next_cursor"])
        self.assertEqual([item["history_id"] for item in second["works"]], ["history-2", "history-1"])

    def test_rename_trash_and_restore_are_persisted_in_sqlite_metadata(self):
        with tempfile.TemporaryDirectory() as root:
            database = CanvasDatabase(Path(root) / "canvas.db")
            database.initialize()
            database.prepend_history({
                "id": "history-2",
                "type": "ecommerce",
                "timestamp": 20,
                "images": ["/output/work.png"],
                "inputs": [{"role": "source", "url": "/input/source.png"}],
            })
            with patch.object(self.main, "DATABASE", database):
                work_id = self.main.all_generated_works()[0]["id"]
                renamed, revision = self.main.update_work_metadata(work_id, name="商品主图", favorite=True, trashed=True)
                self.assertGreater(revision, 0)
                self.assertEqual(renamed["name"], "商品主图")
                self.assertTrue(renamed["favorite"])
                self.assertTrue(renamed["trashed"])
                restored, _ = self.main.update_work_metadata(work_id, trashed=False)
                self.assertFalse(restored["trashed"])
                self.assertEqual(restored["name"], "商品主图")

    def test_reveal_work_opens_local_file_location(self):
        with tempfile.TemporaryDirectory() as root:
            image = Path(root) / "work.png"
            image.write_bytes(b"image")
            work = {"id": "work-a", "url": "/output/work.png", "original_name": "work.png", "created_at": 20}
            with (
                patch.object(self.main, "all_generated_works", return_value=[work]),
                patch.object(self.main, "output_file_from_url", return_value=str(image)),
                patch.object(self.main, "select_file_in_windows_explorer", side_effect=OSError("fallback")),
                patch.object(self.main.subprocess, "Popen") as popen,
            ):
                result = asyncio.run(self.main.reveal_generated_work("work-a"))
            self.assertTrue(result["revealed"])
            self.assertEqual(Path(result["path"]), image)
            popen.assert_called_once()
            command = popen.call_args.args[0]
            self.assertIsInstance(command, str)
            self.assertIn('/select,"', command)
            self.assertIn(str(image), command)

    def test_reveal_work_uses_real_path_resolver_for_legacy_and_current_media(self):
        with tempfile.TemporaryDirectory() as root:
            media = Path(root) / "media"
            generated = media / "generated"
            generated.mkdir(parents=True)
            video = generated / "SHIYIN-000001-20260824.mp4"
            video.write_bytes(b"video")
            work = {"url": "/assets/output/SHIYIN-000001-20260824.mp4"}
            with (
                patch.object(self.main, "OUTPUT_OUTPUT_DIR", str(generated)),
                patch.object(self.main, "reveal_file_in_folder") as reveal,
            ):
                path = self.main.reveal_work_file(work)
            self.assertEqual(Path(path), video)
            reveal.assert_called_once_with(str(video))

    def test_video_stream_proxy_returns_mp4_file_response_for_local_media(self):
        with tempfile.TemporaryDirectory() as root:
            video = Path(root) / "video.mp4"
            video.write_bytes(b"fake-mp4")
            request = Request({"type": "http", "method": "GET", "path": "/api/download-output", "headers": [], "query_string": b""})
            with patch.object(self.main, "output_file_from_url", return_value=str(video)):
                response = self.main.download_output(request, "/assets/output/video.mp4", inline=True)
            self.assertEqual(Path(response.path), video)
            self.assertEqual(response.media_type, "video/mp4")

    def test_canvas_asset_reveal_resolves_indexed_item_to_real_path(self):
        with tempfile.TemporaryDirectory() as root:
            video = Path(root) / "asset.mp4"
            video.write_bytes(b"video")
            item = {"id": "asset-video", "url": "/assets/output/asset.mp4", "kind": "video"}
            with (
                patch.object(self.main, "canvas_assets_index", return_value={"items": [item]}),
                patch.object(self.main, "work_local_file_path", return_value=str(video)),
                patch.object(self.main, "reveal_file_in_folder") as reveal,
            ):
                result = asyncio.run(self.main.reveal_canvas_asset("asset-video"))
            self.assertTrue(result["revealed"])
            self.assertEqual(Path(result["path"]), video)
            reveal.assert_called_once_with(str(video))

    def test_canvas_work_items_use_actual_filename_and_file_modified_time(self):
        with tempfile.TemporaryDirectory() as root:
            first = Path(root) / "SHIYIN-000101-20260824.png"
            second = Path(root) / "SHIYIN-000102-20260824.png"
            first.write_bytes(b"first")
            second.write_bytes(b"second")
            os.utime(first, (100, 100))
            os.utime(second, (200, 200))
            indexed = {
                "items": [
                    {
                        "id": "asset-1",
                        "url": "/assets/output/SHIYIN-000101-20260824.png",
                        "name": "同一个节点名称",
                        "kind": "image",
                        "created_at": 999,
                    },
                    {
                        "id": "asset-2",
                        "url": "/assets/output/SHIYIN-000102-20260824.png",
                        "name": "同一个节点名称",
                        "kind": "image",
                        "created_at": 999,
                    },
                ]
            }
            paths = {
                "/assets/output/SHIYIN-000101-20260824.png": str(first),
                "/assets/output/SHIYIN-000102-20260824.png": str(second),
            }
            with (
                patch.object(self.main, "canvas_assets_index", return_value=indexed),
                patch.object(self.main, "output_file_from_url", side_effect=lambda url: paths.get(url, "")),
            ):
                works = self.main.canvas_generated_work_items({})
        self.assertEqual([item["original_name"] for item in works], [first.name, second.name])
        self.assertEqual([item["created_at"] for item in works], [100.0, 200.0])
        self.assertEqual(len({item["name"] for item in works}), 2)

    def test_video_media_type_is_inferred_when_history_kind_is_task_type(self):
        record = {
            "_history_id": "video-history",
            "type": "online-video",
            "timestamp": 100,
            "images": ["/assets/output/SHIYIN-000001-20260824.mp4"],
            "image_items": [{"url": "/assets/output/SHIYIN-000001-20260824.mp4", "kind": "video"}],
        }
        works = self.main.generated_work_items([record], {})
        self.assertEqual(works[0]["kind"], "online-video")
        self.assertEqual(works[0]["media_type"], "video")

    def test_video_media_type_falls_back_to_displayed_filename_when_url_has_no_extension(self):
        work = {
            "url": "https://cdn.example.test/file/abc123",
            "name": "SHIYIN-000001-20260824.mp4",
            "kind": "online",
        }
        self.assertEqual(self.main.work_media_type(work), "video")

    def test_video_media_filter_uses_actual_media_type(self):
        with patch.object(self.main, "all_works_with_canvas", return_value=[
            {"id": "video", "kind": "online-video", "url": "/assets/output/result.mp4", "created_at": 1},
            {"id": "image", "kind": "online", "url": "/assets/output/result.png", "created_at": 2},
        ]):
            result = asyncio.run(self.main.list_generated_works(limit=20, media_type="video"))
        self.assertEqual([item["id"] for item in result["works"]], ["video"])

    def test_merged_work_items_replace_stale_duplicate_enterprise_names(self):
        stale_name = "SHIYIN-000001-20260824.mp4"
        canvas_items = [
            {
                "id": "canvas-asset-1",
                "name": stale_name,
                "original_name": "SHIYIN-000037-20260821.mp4",
                "url": "/assets/output/SHIYIN-000037-20260821.mp4",
                "kind": "video",
                "created_at": 200,
            },
            {
                "id": "canvas-asset-2",
                "name": stale_name,
                "original_name": "SHIYIN-000136-20260822.mp4",
                "url": "/assets/output/SHIYIN-000136-20260822.mp4",
                "kind": "video",
                "created_at": 100,
            },
        ]
        with (
            patch.object(self.main, "all_generated_works", return_value=[]),
            patch.object(self.main, "canvas_generated_work_items", return_value=canvas_items),
        ):
            works = self.main.all_works_with_canvas({})
        self.assertEqual(
            [item["name"] for item in works],
            ["SHIYIN-000037-20260821.mp4", "SHIYIN-000136-20260822.mp4"],
        )
        self.assertEqual(len({item["name"] for item in works}), 2)

    def test_display_name_uniquifies_duplicate_custom_names(self):
        works = self.main.normalize_work_display_names([
            {
                "name": "同名作品.mp4",
                "original_name": "source-a.mp4",
                "created_at": 20,
            },
            {
                "name": "同名作品.mp4",
                "original_name": "source-b.mp4",
                "created_at": 10,
            },
        ])
        self.assertEqual(works[0]["name"], "同名作品.mp4")
        self.assertNotEqual(works[1]["name"], works[0]["name"])
        self.assertRegex(works[1]["name"], r"^SHIYIN-000002-\d{8}\.mp4$")

    def test_generated_work_items_use_each_local_file_modified_time(self):
        with tempfile.TemporaryDirectory() as root:
            first = Path(root) / "SHIYIN-000201-20260824.png"
            second = Path(root) / "SHIYIN-000202-20260824.png"
            first.write_bytes(b"first")
            second.write_bytes(b"second")
            os.utime(first, (300, 300))
            os.utime(second, (400, 400))
            paths = {
                "/assets/output/SHIYIN-000201-20260824.png": str(first),
                "/assets/output/SHIYIN-000202-20260824.png": str(second),
            }
            with patch.object(self.main, "output_file_from_url", side_effect=lambda url: paths.get(url, "")):
                works = self.main.finalize_work_items([
                    {
                        "id": "work-first",
                        "url": "/assets/output/SHIYIN-000201-20260824.png",
                        "original_name": first.name,
                        "name": first.name,
                        "created_at": 999,
                    },
                    {
                        "id": "work-second",
                        "url": "/assets/output/SHIYIN-000202-20260824.png",
                        "original_name": second.name,
                        "name": second.name,
                        "created_at": 999,
                    },
                ])
        self.assertEqual([item["created_at"] for item in works], [300.0, 400.0])

    def test_reveal_work_falls_back_to_legacy_exports_generated_path(self):
        with tempfile.TemporaryDirectory() as root:
            exports = Path(root) / "exports"
            legacy = exports / "generated"
            legacy.mkdir(parents=True)
            image = legacy / "legacy.png"
            image.write_bytes(b"image")
            data_layout = SimpleNamespace(exports=exports)
            work = {"id": "work-legacy", "url": "/assets/output/legacy.png", "original_name": "legacy.png", "created_at": 20}
            with (
                patch.object(self.main, "DATA_LAYOUT", data_layout),
                patch.object(self.main, "OUTPUT_DIR", str(Path(root) / "exports-root")),
                patch.object(self.main, "output_file_from_url", return_value=""),
                patch.object(self.main, "local_media_file_by_basename", return_value=None),
            ):
                self.assertEqual(self.main.work_local_file_path(work), str(image.resolve()))

    def test_remote_work_never_reveals_an_unrelated_same_named_local_file(self):
        with tempfile.TemporaryDirectory() as root:
            local = Path(root) / "same.mp4"
            local.write_bytes(b"local")
            with (
                patch.object(self.main, "output_file_from_url", return_value=""),
                patch.object(self.main, "local_media_file_by_basename", return_value=str(local)),
            ):
                self.assertEqual(
                    self.main.work_local_file_path({"url": "https://cdn.example/same.mp4"}),
                    "",
                )

    def test_download_all_works_returns_individual_enterprise_named_files(self):
        with tempfile.TemporaryDirectory() as root:
            first = Path(root) / "first.png"
            second = Path(root) / "second.jpg"
            first.write_bytes(b"first")
            second.write_bytes(b"second")
            works = [
                {"id": "work-a", "url": "/output/first.png", "original_name": "first.png", "created_at": 20, "trashed": False},
                {"id": "work-b", "url": "/output/second.jpg", "original_name": "second.jpg", "created_at": 20, "trashed": False},
                {"id": "work-trash", "url": "/output/trash.png", "original_name": "trash.png", "created_at": 20, "trashed": True},
            ]
            with patch.object(self.main, "all_works_with_canvas", return_value=works):
                response = asyncio.run(self.main.download_all_generated_works())
            self.assertEqual(response["count"], 2)
            # 没有画布来源的作品：SHIYIN + 时间；同一次批量共用时间戳，第 2 个起追加 _02。
            self.assertEqual([item["url"] for item in response["items"]], ["/output/first.png", "/output/second.jpg"])
            self.assertRegex(response["items"][0]["name"], r"^SHIYIN\d{14}\.png$")
            self.assertRegex(response["items"][1]["name"], r"^SHIYIN\d{14}_02\.jpg$")
            self.assertEqual(response["items"][0]["name"][6:20], response["items"][1]["name"][6:20])

    def test_download_all_names_use_canvas_title_when_work_has_canvas_source(self):
        works = [
            {"id": "w1", "url": "/output/a.png", "canvas_title": "夏季新品", "created_at": 1, "trashed": False},
            {"id": "w2", "url": "/output/b.mp4", "canvas_title": "夏季新品", "created_at": 1, "trashed": False},
        ]
        with patch.object(self.main, "all_works_with_canvas", return_value=works):
            response = asyncio.run(self.main.download_all_generated_works())
        self.assertRegex(response["items"][0]["name"], r"^夏季新品\d{14}\.png$")
        self.assertRegex(response["items"][1]["name"], r"^夏季新品\d{14}_02\.mp4$")

    def test_clear_all_works_deletes_history_metadata_and_local_output_files(self):
        with tempfile.TemporaryDirectory() as root:
            database = CanvasDatabase(Path(root) / "canvas.db")
            database.initialize()
            output = Path(root) / "output"
            output.mkdir()
            image = output / "first.png"
            image.write_bytes(b"first")
            database.prepend_history({
                "id": "history-clear",
                "type": "ecommerce",
                "timestamp": 30,
                "images": ["/assets/output/first.png"],
            })
            work_id = self.main.work_item_id("history-clear", 0, "/assets/output/first.png")
            database.put_document("works", "metadata", {work_id: {"favorite": True}})
            with (
                patch.object(self.main, "DATABASE", database),
                patch.object(self.main, "OUTPUT_OUTPUT_DIR", str(output)),
                patch.object(self.main, "canvas_generated_work_items", return_value=[]),
                patch.object(self.main, "atlas_generated_work_items", return_value=[]),
                patch.object(self.main, "publish_entity_changed"),
            ):
                result = asyncio.run(self.main.clear_generated_works())
                self.assertTrue(result["success"])
                self.assertEqual(result["total"], 1)
                self.assertEqual(result["deleted_records"], 1)
                self.assertEqual(result["deleted_files"], 1)
                self.assertFalse(image.exists())
                self.assertEqual(database.list_history(), [])
                self.assertEqual(self.main.work_metadata(), {})

    def test_batch_delete_physically_removes_selected_file_and_record(self):
        with tempfile.TemporaryDirectory() as root:
            database = CanvasDatabase(Path(root) / "canvas.db")
            database.initialize()
            output = Path(root) / "output"
            output.mkdir()
            image = output / "selected.png"
            image.write_bytes(b"selected")
            database.prepend_history({
                "id": "history-batch-delete",
                "type": "ecommerce",
                "timestamp": 40,
                "images": ["/assets/output/selected.png"],
            })
            work_id = self.main.work_item_id("history-batch-delete", 0, "/assets/output/selected.png")
            with (
                patch.object(self.main, "DATABASE", database),
                patch.object(self.main, "OUTPUT_OUTPUT_DIR", str(output)),
                patch.object(self.main, "output_file_from_url", side_effect=lambda url: str(image) if str(url).endswith("selected.png") else ""),
                patch.object(self.main, "publish_entity_changed"),
            ):
                result = asyncio.run(self.main.batch_work_action(self.main.WorkBatchRequest(ids=[work_id], action="delete")))
                self.assertTrue(result["success"])
                self.assertEqual(result["deleted_files"], 1)
                self.assertFalse(image.exists())
                self.assertEqual(database.list_history(), [])
                self.assertEqual(self.main.work_metadata(), {})

    def test_batch_trash_keeps_file_and_marks_record_recoverable(self):
        with tempfile.TemporaryDirectory() as root:
            database = CanvasDatabase(Path(root) / "canvas.db")
            database.initialize()
            output = Path(root) / "output"
            output.mkdir()
            image = output / "kept.png"
            image.write_bytes(b"kept")
            database.prepend_history({
                "id": "history-batch-trash",
                "type": "ecommerce",
                "timestamp": 41,
                "images": ["/assets/output/kept.png"],
            })
            work_id = self.main.work_item_id("history-batch-trash", 0, "/assets/output/kept.png")
            with (
                patch.object(self.main, "DATABASE", database),
                patch.object(self.main, "OUTPUT_OUTPUT_DIR", str(output)),
                patch.object(self.main, "output_file_from_url", side_effect=lambda url: str(image) if str(url).endswith("kept.png") else ""),
                patch.object(self.main, "publish_entity_changed"),
            ):
                result = asyncio.run(self.main.batch_work_action(self.main.WorkBatchRequest(ids=[work_id], action="trash")))
                self.assertTrue(result["success"])
                self.assertTrue(image.exists())
                listed = asyncio.run(self.main.list_generated_works(include_trashed=True))
                self.assertTrue(listed["works"][0]["trashed"])

    def test_media_reconcile_counts_references_and_cleans_orphans(self):
        with tempfile.TemporaryDirectory() as root:
            root_path = Path(root)
            output = root_path / "output"
            input_dir = root_path / "input"
            uploads = root_path / "uploads"
            legacy_output = root_path / "legacy-output"
            assets = root_path / "assets"
            for folder in (output, input_dir, uploads, legacy_output, assets):
                folder.mkdir(parents=True)
            used = output / "used.png"
            task_used = output / "task-used.png"
            orphan = output / "orphan.png"
            used.write_bytes(b"used")
            task_used.write_bytes(b"task-used")
            orphan.write_bytes(b"orphan")
            old = time.time() - 3 * 24 * 60 * 60
            os.utime(orphan, (old, old))
            database = CanvasDatabase(root_path / "canvas.db")
            database.initialize()
            database.prepend_history({
                "id": "history-media",
                "type": "ecommerce",
                "timestamp": 20,
                "images": ["/assets/output/used.png"],
            })
            database.save_canvas({
                "id": "canvas-media",
                "title": "媒体引用",
                "project": "default",
                "kind": "classic",
                "updated_at": 30,
                "nodes": [{"id": "node-used", "url": "/assets/output/used.png"}],
            }, touch=False)
            database.upsert_task("ecommerce", {
                "id": "ecommerce-media-reference",
                "status": "succeeded",
                "result": {"images": ["/assets/output/task-used.png"]},
            })
            with (
                patch.object(self.main, "DATABASE", database),
                patch.object(self.main, "OUTPUT_OUTPUT_DIR", str(output)),
                patch.object(self.main, "OUTPUT_INPUT_DIR", str(input_dir)),
                patch.object(self.main, "LOCAL_UPLOAD_DIR", str(uploads)),
                patch.object(self.main, "OUTPUT_DIR", str(legacy_output)),
                patch.object(self.main, "ASSETS_DIR", str(assets)),
            ):
                reconciled = self.main.reconcile_internal_media_index()
                self.assertEqual(reconciled["summary"]["categories"]["output"]["count"], 3)
                self.assertEqual(reconciled["summary"]["orphaned"]["output"]["count"], 1)
                dry_run = self.main.cleanup_orphan_internal_media(grace_seconds=24 * 60 * 60, dry_run=True)
                self.assertEqual(dry_run["candidate_count"], 1)
                self.assertTrue(orphan.exists())
                cleaned = self.main.cleanup_orphan_internal_media(grace_seconds=24 * 60 * 60, dry_run=False)
                self.assertEqual(cleaned["deleted_files"], 1)
                self.assertFalse(orphan.exists())
                self.assertTrue(used.exists())
                self.assertTrue(task_used.exists())


if __name__ == "__main__":
    unittest.main()
