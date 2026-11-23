import asyncio
import io
import json
import threading
import time
import sys
from pathlib import Path

import pytest
from fastapi import UploadFile

import main
from canvas_core import runtime
from canvas_core import video_upload as module
from canvas_core.video_clip import VideoClipTools


@pytest.fixture(autouse=True)
def video_queue():
    module.start_browser_transcodes()
    yield
    module.stop_browser_transcodes()


def wait_ready(store, identifier):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        result = module.get_browser_playback_status(store, identifier)
        if result['status'] in {'ready', 'failed'}:
            return result
        time.sleep(0.01)
    raise AssertionError('播放任务未结束')


def test_enqueue_returns_before_converter_and_resumes_persisted_job(monkeypatch, tmp_path):
    monkeypatch.setattr(module, 'resolve_video_clip_tools', lambda: VideoClipTools('ffmpeg', 'ffprobe'))
    calls = []
    def convert(_source, destination):
        calls.append(1); time.sleep(0.2); Path(destination).write_bytes(b'playable'); return True
    monkeypatch.setattr(module, 'browser_playback_proxy', convert)
    source = tmp_path / 'input.mov'; source.write_bytes(b'original')
    destination = tmp_path / 'input_playback.mp4'; store = tmp_path / 'jobs'
    start = time.perf_counter()
    job = module.queue_browser_playback(str(source), str(destination), '/assets/input/input.mov', '/assets/input/input_playback.mp4', str(store))
    assert time.perf_counter() - start < 0.1
    ready = wait_ready(str(store), job['id'])
    assert ready['preview_url'].endswith('_playback.mp4') and source.read_bytes() == b'original'
    record = store / (job['id'] + '.json')
    value = json.loads(record.read_text(encoding='utf-8')); value['status'] = 'pending'
    record.write_text(json.dumps(value), encoding='utf-8')
    module.get_browser_playback_status(str(store), job['id'])
    assert wait_ready(str(store), job['id'])['status'] == 'ready'
    assert len(calls) == 2


def test_missing_tools_reject_non_native_container_immediately(monkeypatch, tmp_path):
    monkeypatch.setattr(module, 'resolve_video_clip_tools', lambda: VideoClipTools('', ''))
    source = tmp_path / 'input.mov'; source.write_bytes(b'original')
    with pytest.raises(RuntimeError, match='FFprobe|组件'):
        module.queue_browser_playback(str(source), str(tmp_path / 'proxy.mp4'), '/assets/input/input.mov', '/assets/input/proxy.mp4', str(tmp_path / 'jobs'))
    assert source.read_bytes() == b'original'


def test_upload_returns_pending_without_calling_blocking_proxy(monkeypatch, tmp_path):
    monkeypatch.setattr(main, 'output_path_for', lambda name, _kind: str(tmp_path / name))
    monkeypatch.setattr(main, 'output_url_for', lambda name, _kind: '/assets/input/' + name)
    monkeypatch.setattr(main, 'register_internal_media_object', lambda *_args: None)
    monkeypatch.setattr(main, 'prewarm_upload_media_previews', lambda *_args: None)
    monkeypatch.setattr(main, 'enqueue_uploaded_video_playback', lambda *_args: {'id': 'a' * 24, 'status': 'pending'})
    monkeypatch.setattr(main, 'browser_playback_proxy', lambda *_args: (_ for _ in ()).throw(AssertionError('等待了转码')))
    file = UploadFile(io.BytesIO(b'video'), filename='input.mov')
    result = asyncio.run(main.upload_ai_reference([file]))['files'][0]
    assert result['transcode']['status'] == 'pending'
    assert Path(tmp_path / Path(result['url']).name).read_bytes() == b'video'


def test_runtime_shutdown_runs_owned_cleanup_callbacks(monkeypatch):
    class Server:
        should_exit = False
    server = Server()
    monkeypatch.setattr(runtime, '_ACTIVE_SERVER', server)
    called = threading.Event()
    unsubscribe = runtime.register_shutdown_callback(called.set)
    try:
        assert runtime.request_shutdown() and server.should_exit and called.is_set()
    finally:
        unsubscribe()


def test_shutdown_terminates_owned_converter_process(monkeypatch, tmp_path):
    monkeypatch.setattr(module, 'resolve_video_clip_tools', lambda: VideoClipTools('ffmpeg', 'ffprobe'))
    def convert(_source, _destination):
        result = module._run_process([sys.executable, '-c', 'import time;time.sleep(30)'], timeout=40)
        if result.returncode:
            raise RuntimeError('cancelled')
        return False
    monkeypatch.setattr(module, 'browser_playback_proxy', convert)
    source = tmp_path / 'input.mov'; source.write_bytes(b'original')
    module.queue_browser_playback(str(source), str(tmp_path / 'proxy.mp4'), '/assets/input/input.mov', '/assets/input/proxy.mp4', str(tmp_path / 'jobs'))
    deadline = time.monotonic() + 3
    while not module._PROCESSES and time.monotonic() < deadline:
        time.sleep(0.01)
    assert module._PROCESSES
    owned = list(module._PROCESSES)
    started = time.monotonic(); module.stop_browser_transcodes()
    for process in owned:
        assert process.wait(timeout=3) != 0
    assert time.monotonic() - started < 3
    assert source.read_bytes() == b'original'
