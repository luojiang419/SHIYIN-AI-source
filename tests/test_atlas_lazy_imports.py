"""导入 Atlas 局部编辑链不应加载 cv2/numpy，首次使用相关函数时才加载。"""
import subprocess
import sys
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

IMPORT_ONLY = """
import sys
{imports}
loaded = sorted(name for name in ('cv2', 'numpy') if name in sys.modules)
assert not loaded, loaded
"""

FIRST_USE = """
import sys
from PIL import Image
from {pkg} import local_masks
assert 'cv2' not in sys.modules
mask = Image.new('L', (16, 16), 0)
mask.paste(255, (4, 4, 12, 12))
alpha = local_masks.inward_alpha(mask, 2)
assert alpha.size == (16, 16)
assert 'cv2' in sys.modules and 'numpy' in sys.modules
"""


def run(code: str, cwd: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-c", textwrap.dedent(code)],
        cwd=cwd, capture_output=True, text=True, timeout=120,
    )


class AtlasLazyImportTests(unittest.TestCase):
    def test_integrated_import_chain_skips_cv2(self):
        imports = "\n".join(
            f"import canvas_core.atlas.{name}"
            for name in ("shiyin_bridge", "edit_jobs", "local_edits", "local_masks")
        )
        result = run(IMPORT_ONLY.format(imports=imports), ROOT)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_integrated_first_use_loads_cv2(self):
        result = run(FIRST_USE.format(pkg="canvas_core.atlas"), ROOT)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_standalone_import_chain_skips_cv2(self):
        root = ROOT / "atlas-reconstruct-vision"
        imports = "\n".join(
            f"import atlas.{name}" for name in ("edit_jobs", "local_edits", "local_masks")
        )
        result = run(IMPORT_ONLY.format(imports=imports), root)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_standalone_first_use_loads_cv2(self):
        result = run(FIRST_USE.format(pkg="atlas"), ROOT / "atlas-reconstruct-vision")
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
