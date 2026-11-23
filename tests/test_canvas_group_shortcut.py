import json
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
CANVAS_JS = (ROOT / "static" / "js" / "canvas.js").read_text(encoding="utf-8")


def _extract_function(source: str, name: str) -> str:
    start = source.index(f"function {name}(")
    brace = source.index("{", start)
    depth = 0
    for index in range(brace, len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[start:index + 1]
    raise AssertionError(f"JavaScript function {name} is incomplete")


def test_group_shortcut_keeps_every_original_connection():
    group = _extract_function(CANVAS_JS, "groupSelectedImages")
    platform = _extract_function((ROOT / "static/js/canvas-platform-groups.js").read_text(encoding="utf-8"), "isCanvasPlatformGroup")
    script = f"""
const nodes = [
    {{id:'upstream', type:'image', x:0, y:0, w:240, h:160}},
    {{id:'prompt', type:'prompt', x:300, y:0, w:240, h:160}},
    {{id:'generator', type:'generator', x:600, y:0, w:240, h:160}},
    {{id:'downstream', type:'output', x:900, y:0, w:240, h:160}}
];
let connections = [
    {{id:'input-image', from:'upstream', to:'generator', inputRole:'reference'}},
    {{id:'input-prompt', from:'prompt', to:'generator', inputRole:'prompt'}},
    {{id:'output', from:'generator', to:'downstream'}}
];
const selected = new Set(['upstream', 'prompt', 'generator']);
let nextId = 0;
const ensureCanvas = () => true;
const pushUndo = () => {{}};
const nodeBounds = () => ({{x:0, y:0, w:840, h:160}});
const uid = () => `grp-${{++nextId}}`;
const syncGeneratorInputs = () => {{}};
const refreshGeneratorInputViews = () => {{}};
const render = () => {{}};
const scheduleSave = () => {{}};
{platform}
{group}
const before = JSON.stringify(connections);
groupSelectedImages();
console.log(JSON.stringify({{before, after: JSON.stringify(connections), group: nodes.at(-1)}}));
"""
    result = subprocess.run(
        ["node", "-e", script], cwd=ROOT, check=True, capture_output=True, text=True
    )
    actual = json.loads(result.stdout)
    assert actual["after"] == actual["before"]
    assert actual["group"]["items"] == ["upstream", "prompt", "generator"]
    assert "handoffExistingInputsToGroup" not in group
