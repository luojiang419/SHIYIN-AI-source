"""任务336前端静态约束：共享入口、搜索组件、Ctrl+F 拦截与统一命名。"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"


def read(*parts):
    return (STATIC.joinpath(*parts)).read_text(encoding="utf-8")


class SharingFrontendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.list_js = read("js", "canvas-list.js")
        cls.sharing_js = read("js", "canvas-list-sharing.js")
        cls.search_js = read("js", "canvas-search.js")
        cls.canvas_js = read("js", "canvas.js")
        cls.list_html = read("canvas-list.html")
        cls.canvas_html = read("canvas.html")
        cls.works_html = read("works.html")
        cls.index_html = read("index.html")
        cls.session_js = read("js", "canvas-session-host.js")
        cls.sw = read("media-cache-sw.js")

    def test_card_share_button_does_not_start_drag_or_open_canvas(self):
        self.assertIn("shareBtn.onmousedown = e => e.stopPropagation();", self.list_js)
        self.assertIn("shareBtn.onclick = e => { e.stopPropagation(); window.CanvasListSharing?.onShareClick", self.list_js)

    def test_switching_views_does_not_reset_the_board_viewport(self):
        body = self.list_js[self.list_js.index("function selectProject(pid){"):]
        body = body[:body.index("function startProjectRename")]
        self.assertIn("window.CanvasListSharing?.leave()", body)
        # 回到同一项目只重绘侧栏，不调用 renderBoard/resetView。
        early = body[:body.index("currentProjectId = pid;")]
        self.assertIn("renderProjects()", early)
        self.assertNotIn("resetView()", early)
        self.assertNotIn("renderBoard()", early)

    def test_search_is_debounced_cancellable_and_ime_safe(self):
        self.assertIn("const DEBOUNCE_MS = 120;", self.search_js)
        self.assertIn("new AbortController()", self.search_js)
        self.assertIn("this.request?.abort()", self.search_js)
        self.assertIn("compositionstart", self.search_js)
        self.assertIn("compositionend", self.search_js)
        self.assertRegex(self.search_js, r"event\.isComposing\s*\|\|\s*event\.keyCode === 229")
        # 个人与共享两个分区用分割线隔开，方向键在所有行中连续移动。
        self.assertIn('class="cs-divider"', self.search_js)
        self.assertIn("(this.active + delta + this.rows.length) % this.rows.length", self.search_js)

    def test_workspace_search_results_are_cards_in_the_main_area(self):
        # 工作台：结果在主体区域以卡片展示（我的工程 / 共享项目，中间分割线），不再使用下拉列表。
        self.assertIn("onResults:(data, query) => showSearchResults(data, query)", self.sharing_js)
        self.assertIn("function renderSearchResults()", self.sharing_js)
        self.assertIn('class="wsh-divider"', self.sharing_js)
        self.assertIn("wsh-pcard", self.sharing_js)
        self.assertIn("this.onResults(data, this.query);", self.search_js)
        self.assertIn("if(this.onResults){", self.search_js)
        # 退出搜索回到进入前的视图；搜索视图不写入“上次视图”。
        self.assertIn("view !== 'search'", self.sharing_js)
        self.assertIn("onViewChanged: shared => { renderProjects();", self.list_js)

    def test_ctrl_f_is_intercepted_in_workspace_editor_and_shell(self):
        self.assertIn("isFindShortcut", self.search_js)
        self.assertRegex(self.sharing_js, r"document\.addEventListener\('keydown', onFindShortcut, true\)")
        self.assertIn("event.preventDefault();", self.sharing_js[self.sharing_js.index("function onFindShortcut"):])
        self.assertIn("openCanvasQuickSearch", self.canvas_js)
        self.assertRegex(self.canvas_js, r"isFindShortcut\(event\)[^\n]*\n[^\n]*\n[^\n]*preventDefault")
        self.assertIn("type:'canvas-quick-search'", self.index_html)
        self.assertIn("canvas-quick-search", self.list_js)

    def test_clicking_a_shared_card_pulls_a_copy_instead_of_browsing(self):
        self.assertIn("function pullOrOpen(item)", self.sharing_js)
        self.assertIn("pullOrOpen(item);", self.sharing_js)
        self.assertIn("if(act === 'browse') return openBrowse(id);", self.sharing_js)
        # 已拉取且源项目未更新时打开已有副本，避免重复。
        self.assertIn("Number(fork.revision) >= Number(item.revision)", self.sharing_js)
        # 拉取完成后直接进入副本画布，不再弹确认框。
        body = self.sharing_js[self.sharing_js.index("async function forkProject(item)"):]
        body = body[:body.index("/* ===== 预览灯箱 ===== */")]
        self.assertIn("ctx.openCanvas(copy);", body)
        self.assertNotIn("confirmDialog", body)

    def test_prompt_node_text_fills_the_node_and_footer_stays_at_the_bottom(self):
        # 全局文本编辑器会给编辑框写死高度；提示词节点用 data-text-focus-fill 退出，随节点高度伸缩。
        focus_js = read("js", "text-focus-editor.js")
        self.assertIn("el.hasAttribute?.('data-text-focus-fill')", focus_js)
        self.assertIn("data-text-focus-fill contenteditable=\"true\"", self.canvas_js)
        css = read("css", "canvas.css")
        self.assertIn(".node.sized.prompt-node .prompt-node-text[data-text-focus-fill] { flex:1 1 0;", css)

    def test_editor_search_returns_to_workspace_for_shared_projects(self):
        self.assertIn("function back(source, project, extra)", self.session_js)
        self.assertIn("...(extra || {})", self.session_js)
        self.assertIn("event.data.sharedAction", self.list_js)

    def test_all_download_entry_points_use_the_naming_module(self):
        for stale in ("canvas-output-${Date.now()}", "canvas-log-${", "-selected`"):
            self.assertNotIn(stale, self.canvas_js)
        self.assertIn("function canvasResourceFileName(", self.canvas_js)
        self.assertIn("ShiyinResourceNaming", self.canvas_js)
        body = self.canvas_js[self.canvas_js.index("function downloadUrl(url, filename='download'){"):]
        body = body[:body.index("function openWorkflowTransferModal")]
        self.assertIn("canvasResourceFileName(raw, filename)", body)
        # 工作流导出属于工程文件，保持原样。
        self.assertIn("json|zip", body)
        saver = self.canvas_js[self.canvas_js.index("async function saveCanvasItemsToDirectory"):][:900]
        self.assertIn("canvasResourceFileName(item.url, item.name, index + 1, usable.length, stamp)", saver)

    def test_pages_load_the_naming_and_search_scripts(self):
        for html in (self.list_html, self.canvas_html, self.works_html):
            self.assertIn("/static/js/resource-naming.js", html)
        for html in (self.list_html, self.canvas_html):
            self.assertIn("/static/js/canvas-search.js", html)
        order = [m.start() for m in re.finditer(r"resource-naming\.js|canvas-search\.js|canvas-list-sharing\.js|canvas-list\.js", self.list_html)]
        self.assertEqual(order, sorted(order))
        self.assertLess(self.list_html.index("canvas-list-sharing.js"), self.list_html.index("/static/js/canvas-list.js"))

    def test_shared_media_is_cached_as_immutable_by_the_service_worker(self):
        self.assertIn("url.pathname.startsWith('/shared-media/')", self.sw)

    def test_shared_library_source_imports_before_use(self):
        self.assertIn("SHARED_CANVAS_ASSET_LIBRARY_ID", self.canvas_js)
        self.assertIn("/api/shared/works/${encodeURIComponent(asset.sharedWorkId)}/import", self.canvas_js)
        self.assertIn("payload.asset = await importCanvasSharedAsset(payload.asset)", self.canvas_js)

    def test_works_page_downloads_with_canvas_title(self):
        works_js = read("js", "works.js")
        self.assertIn("function resourceDownloadName(work)", works_js)
        self.assertIn("work?.canvas_title||'SHIYIN'", works_js)


if __name__ == "__main__":
    unittest.main()
