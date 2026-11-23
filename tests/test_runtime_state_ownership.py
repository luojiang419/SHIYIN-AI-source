import json
import os
from dataclasses import replace

from canvas_core import runtime


def test_old_backend_cannot_remove_new_runtime_state(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime, 'RUNTIME_OPTIONS', replace(runtime.RUNTIME_OPTIONS, data_dir=str(tmp_path)))
    run = tmp_path / 'run'
    run.mkdir()
    newer = {'pid': os.getpid() + 123, 'status': 'running', 'port': 4567}
    (run / 'backend.json').write_text(json.dumps(newer))
    (run / 'backend.pid').write_text(str(newer['pid']))
    runtime._clear_runtime_files()
    assert json.loads((run / 'backend.json').read_text()) == newer
    assert (run / 'backend.pid').read_text() == str(newer['pid'])


def test_owner_marks_stopped_and_removes_only_own_pid(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime, 'RUNTIME_OPTIONS', replace(runtime.RUNTIME_OPTIONS, data_dir=str(tmp_path)))
    runtime._write_runtime_state('running', 4567)
    runtime._clear_runtime_files()
    assert not (tmp_path / 'run/backend.pid').exists()
    state = json.loads((tmp_path / 'run/backend.json').read_text())
    assert state['status'] == 'stopped' and state['pid'] == os.getpid()
