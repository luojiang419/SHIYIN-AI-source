"""完整热更新保留旧安装VERSION时，实际新后端必须报告新构建版本。"""
import ast
import os
from pathlib import Path
import re
import time
from types import SimpleNamespace

import pytest


def version_reader(tmp_path):
    source = (Path(__file__).resolve().parents[1]/'main.py').read_text(encoding='utf-8')
    node = next(n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name == 'current_app_version')
    scope = {'APP_VERSION': '2.0.22', 'APP_PATHS': SimpleNamespace(version_file=tmp_path/'VERSION'),
             'os': os, 're': re, 'time': time}
    exec(compile(ast.Module(body=[node], type_ignores=[]), 'version_reader', 'exec'), scope)
    return scope['current_app_version']


@pytest.mark.parametrize('installed,expected', [('2.0.21','2.0.22'), ('2.0.22','2.0.22'), ('2.0.23','2.0.23')])
def test_updated_backend_reports_latest_real_build_version(tmp_path, installed, expected):
    (tmp_path/'VERSION').write_text(installed,encoding='utf-8')
    assert version_reader(tmp_path)() == expected


def test_isolated_hot_update_without_baseline_file_uses_embedded_version(tmp_path):
    assert version_reader(tmp_path)() == '2.0.22'
