import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
BRIDGE = (ROOT / "src" / "canvas-engine-upstream" / "bridge.tsx").read_text(encoding="utf-8")


class CanvasViewportDragPerformanceTests(unittest.TestCase):
    def test_viewport_transform_does_not_sync_render_every_drag_frame(self):
        body = BRIDGE[BRIDGE.index("updateViewport(viewport)"):BRIDGE.index("refreshVisibility()", BRIDGE.index("updateViewport(viewport)"))]
        self.assertIn("applyViewportTransform(scene.viewport)", body)
        self.assertIn("scheduleViewportVisibilityRender()", body)
        self.assertNotIn("draw();", body)

    def test_virtualized_nodes_render_only_when_the_visible_set_changes(self):
        start = BRIDGE.index("const scheduleViewportVisibilityRender")
        end = BRIDGE.index("draw();", start) + len("draw();")
        body = BRIDGE[start:end]
        self.assertIn("visibleNodesFor(scene, size)", body)
        self.assertIn("mount.getBoundingClientRect()", body)
        self.assertIn("nextVisibleKey !== renderedVisibleKey", body)


if __name__ == "__main__":
    unittest.main()
