"""验证分类后的打包配置在项目外工作目录下仍能解析源码和资源。"""
import ast
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("name", ["canvas-backend", "person-depth-worker", "video-depth-worker"])
def test_spec_inputs_resolve_from_another_working_directory(name, tmp_path, monkeypatch):
    spec = ROOT / "installer/pyinstaller" / (name + ".spec")
    monkeypatch.chdir(tmp_path)
    tree = ast.parse(spec.read_text(encoding="utf-8"))
    context = {"__builtins__": {}, "Path": Path, "str": str, "SPECPATH": str(spec.parent)}
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in {"project_root", "lab_root"}
                                                 for t in node.targets):
            exec(compile(ast.Module(body=[node], type_ignores=[]), str(spec), "exec"), context)
    assert context["project_root"] == ROOT
    analysis = next(n for n in ast.walk(tree) if isinstance(n, ast.Call)
                    and isinstance(n.func, ast.Name) and n.func.id == "Analysis")
    sources = eval(compile(ast.Expression(analysis.args[0]), str(spec), "eval"), context)
    assert sources and all(Path(source).is_absolute() and Path(source).is_file() for source in sources)
    datas = next(k.value for k in analysis.keywords if k.arg == "datas")
    for item in datas.elts:
        if isinstance(item, ast.Tuple):
            source, destination = eval(compile(ast.Expression(item), str(spec), "eval"), context)
            assert Path(source).is_absolute() and Path(source).exists()
            assert not Path(destination).is_absolute()
