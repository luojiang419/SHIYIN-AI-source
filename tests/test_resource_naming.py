import json
import subprocess
import unittest
from pathlib import Path

from canvas_core import resource_naming

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "tests" / "fixtures" / "resource-naming-cases.json"


class ResourceNamingTests(unittest.TestCase):
    def test_shared_vectors(self):
        cases = json.loads(FIXTURE.read_text(encoding="utf-8"))["build"]
        self.assertGreaterEqual(len(cases), 10)
        for case in cases:
            with self.subTest(case["name"]):
                actual = resource_naming.build(
                    case["title"], case["ext"], tuple(case["date"]), case["index"], case["total"]
                )
                self.assertEqual(actual, case["expected"])

    def test_batch_uses_one_timestamp_and_sequence(self):
        names = resource_naming.batch("工程", ["png", "png", "mp4"], (2026, 11, 20, 15, 30, 45))
        self.assertEqual(names, ["工程20261120153045.png", "工程20261120153045_02.png", "工程20261120153045_03.mp4"])

    def test_filename_never_exceeds_limit(self):
        name = resource_naming.build("x" * 500, "png", (2026, 1, 1, 0, 0, 0), index=2, total=3)
        self.assertLessEqual(len(name), resource_naming.FILENAME_MAX_CHARS)

    def test_javascript_twin_matches_vectors(self):
        script = ROOT / "tests" / "resource-naming.cjs"
        result = subprocess.run(["node", str(script)], capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
