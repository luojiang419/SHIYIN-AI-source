import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent


class CanvasCreateMenuLayoutTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.javascript = (ROOT / "static" / "js" / "canvas.js").read_text(encoding="utf-8")
        cls.styles = (ROOT / "static" / "css" / "canvas.css").read_text(encoding="utf-8")

    def test_menu_switches_to_two_columns_only_when_bottom_space_is_short(self):
        match = re.search(
            r"function openCreateMenu\(clientX, clientY\)\{(?P<body>.*?)\n\}",
            self.javascript,
            re.DOTALL,
        )
        self.assertIsNotNone(match)
        body = match.group("body")
        self.assertIn("createMenu.classList.remove('create-menu-two-column')", body)
        self.assertIn("const singleColumnHeight = estimateClassicCreateMenuSingleColumnHeight()", body)
        self.assertEqual(body.count("getBoundingClientRect()"), 1)
        self.assertIn("clientY + singleColumnHeight + viewportMargin > window.innerHeight", body)
        self.assertIn("createMenu.classList.toggle('create-menu-two-column', lacksBottomSpace)", body)

    def test_two_column_menu_is_clamped_inside_the_viewport(self):
        self.assertIn(
            ".create-menu.open.create-menu-two-column { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr));",
            self.styles,
        )
        self.assertIn("max-height:calc(100vh - 20px); overflow-y:auto;", self.styles)
        self.assertIn("window.innerWidth - menuRect.width - viewportMargin", self.javascript)
        self.assertIn("window.innerHeight - menuRect.height - viewportMargin", self.javascript)

    def test_purpose_categories_cover_every_existing_node_entry(self):
        html = (ROOT / 'static/canvas.html').read_text(encoding='utf-8')
        source_menu = html.split('id="createMenu"', 1)[1].split('id="linkCreateMenu"', 1)[0]
        node_types = set(re.findall(r"menuAdd\('([^']+)'\)", source_menu))
        module = (ROOT / 'static/js/canvas-purpose-menu.js').read_text(encoding='utf-8')
        definitions = module.split('const definitions = [', 1)[1].split('const known =', 1)[0]
        categorized = set(re.findall(r"'([^']*)'", definitions))
        self.assertFalse(node_types - categorized, f'未分类的节点入口: {node_types - categorized}')
        self.assertIn("'workflow'", definitions)
        self.assertIn('menuCreateFilmWorkflow()', source_menu)

    def test_formal_page_loads_purpose_module_before_canvas_without_lab_injection(self):
        html = (ROOT / 'static/canvas.html').read_text(encoding='utf-8')
        self.assertLess(html.index('/static/js/canvas-purpose-menu.js?'), html.index('/static/js/canvas.js?'))
        self.assertIn('/static/css/canvas-purpose-menu.css?', html)
        self.assertNotIn('/menu-lab/', html)


if __name__ == "__main__":
    unittest.main()
