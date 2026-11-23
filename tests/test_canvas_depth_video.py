import io
import json
import pytest
from pathlib import Path

import canvas_core.video_depth as video_depth
from canvas_core.video_depth import VideoDepthTaskService


ROOT = Path(__file__).resolve().parents[1]


def test_depth_video_frontend_contract():
    shared = (ROOT / "static/js/canvas-special-nodes.js").read_text(encoding="utf-8")
    styles = (ROOT / "static/css/canvas-special-nodes.css").read_text(encoding="utf-8")
    classic = (ROOT / "static/js/canvas.js").read_text(encoding="utf-8")
    smart = (ROOT / "static/js/smart-canvas.js").read_text(encoding="utf-8")
    classic_html = (ROOT / "static/canvas.html").read_text(encoding="utf-8")
    smart_html = (ROOT / "static/smart-canvas.html").read_text(encoding="utf-8")

    assert "depthVideoBodyHtml" in shared
    assert "bindDepthVideo" in shared
    assert 'accept="video/*,.mkv,.avi"' in shared
    assert 'data-depth-video-play="input"' not in shared  # generated through the shared player helper
    assert 'data-depth-video-play="${slot}"' in shared
    assert "object-fit:contain" in styles
    assert "aspect-ratio:16/9" in styles
    assert "depth-video-preview-grid" in styles
    assert 'data-special-action="compare-depth-video"' in shared
    assert 'data-special-action="import-depth-video-runtime"' not in shared
    assert 'data-depth-video-seek="${slot}"' in shared
    assert "function openDepthVideoCompare(node)" in shared
    assert "depth-video-compare-wipe" in styles
    assert "type:'depthVideo'" in classic
    assert "specialType:'depth-video'" in smart
    assert "getInputVideo:classicSpecialInputVideo" in classic
    assert "getInputVideo:smartSpecialInputVideo" in smart
    assert "['panorama','dwpose','autoCutout','depthMap','depthVideo','angle'].includes(node.type)" in classic
    assert "node.type === 'depthVideo' ? 'video' : 'image'" in classic
    assert "menuAdd('depthVideo')" in classic_html
    assert 'data-create-type="depth-video"' in smart_html


def test_depth_video_api_contract():
    main_source = (ROOT / "main.py").read_text(encoding="utf-8")
    assert '@app.post("/api/video-depth/upload")' in main_source
    assert '@app.post("/api/video-depth/tasks", status_code=202)' in main_source
    assert '@app.get("/api/video-depth/tasks/{task_id}")' in main_source
    assert "2 * 1024 * 1024 * 1024" in main_source


def test_service_runs_validated_full_video_profile(tmp_path, monkeypatch):
    service = VideoDepthTaskService(tmp_path)
    service.worker.parent.mkdir(parents=True)
    service.worker.write_text("# worker", encoding="utf-8")
    service.python.parent.mkdir(parents=True)
    service.python.write_text("", encoding="utf-8")
    service.deployment.parent.mkdir(parents=True, exist_ok=True)
    service.deployment.write_text(json.dumps({"models": [{"key": "vda_base_fp16_relative", "ready": True}]}), encoding="utf-8")
    source = tmp_path / "input.mp4"
    source.write_bytes(b"video")
    output_root = tmp_path / "outputs"
    captured = {}

    class FakeProcess:
        def __init__(self, command, **kwargs):
            captured["command"] = command
            output_dir = Path(command[command.index("--output-dir") + 1])
            output_dir.mkdir(parents=True, exist_ok=True)
            output = output_dir / "depth-preview.mp4"
            output.write_bytes(b"depth-video")
            result = {"outputVideoPath": str(output), "input": {"processedWidth": 1080, "processedHeight": 1920, "processedFps": 30, "processedFrames": 90}}
            self.stdout = io.StringIO('\n'.join([
                json.dumps({"type": "progress", "percent": 48, "message": "推理中"}),
                json.dumps({"type": "result", "result": result}),
            ]) + '\n')
            self.stderr = io.StringIO("")

        def wait(self):
            return 0

    monkeypatch.setattr(video_depth.subprocess, "Popen", FakeProcess)
    task_id = "task"
    service._tasks[task_id] = {"id": task_id}
    service._run(task_id, source, output_root / task_id, lambda path: "/assets/output/" + Path(path).name)
    task = service.get(task_id)

    assert task["status"] == "done"
    assert task["progress"] == 100
    assert (task["width"], task["height"], task["fps"], task["frameCount"]) == (1080, 1920, 30.0, 90)
    command = captured["command"]
    assert command[command.index("--model") + 1] == "vda_base_fp16_relative"
    assert command[command.index("--input-size") + 1] == "322"
    assert command[command.index("--target-fps") + 1] == "-1"
    assert command[command.index("--max-frames") + 1] == "-1"
    assert command[command.index("--max-resolution") + 1] == "-1"


def test_video_depth_service_closes_persistent_worker(tmp_path):
    service = VideoDepthTaskService(tmp_path)

    class FakeInput:
        def __init__(self):
            self.content = b""

        def write(self, content):
            self.content += content

        def flush(self):
            pass

    class FakeProcess:
        def __init__(self):
            self.stdin = FakeInput()
            self.killed = False

        def poll(self):
            return None

        def wait(self, timeout=None):
            return 0

        def kill(self):
            self.killed = True

    process = FakeProcess()
    service._worker_process = process
    service.close()

    assert json.loads(process.stdin.content.decode("utf-8"))["op"] == "shutdown"
    assert service._worker_process is None


@pytest.mark.parametrize('broken_pipe', [False, True])
@pytest.mark.parametrize('unsupported_serve', [False, True])
def test_service_falls_back_to_legacy_worker_during_runtime_rollout(tmp_path, monkeypatch, broken_pipe, unsupported_serve):
    service = VideoDepthTaskService(tmp_path)
    service.worker.parent.mkdir(parents=True)
    service.worker.write_text("# worker", encoding="utf-8")
    service.python.parent.mkdir(parents=True)
    service.python.write_text("", encoding="utf-8")
    service.deployment.parent.mkdir(parents=True, exist_ok=True)
    service.deployment.write_text(json.dumps({"models": [{"key": "vda_base_fp16_relative", "ready": True}]}), encoding="utf-8")
    source = tmp_path / "input.mp4"
    source.write_bytes(b"video")
    launches = []

    class Input:
        def write(self, _content):
            if broken_pipe:
                raise BrokenPipeError('worker has closed stdin')
        def flush(self): pass

    class Process:
        def __init__(self, command, **_kwargs):
            launches.append(command)
            self.stdin = Input() if "serve" in command else None
            self.stdout = io.BytesIO(b"")
            self.stderr = io.BytesIO(b"error: argument command: invalid choice: 'serve' (choose from 'infer', 'status')" if unsupported_serve else b'CUDA out of memory')
            self.returncode = 0

        # Windows may report the process as running briefly after stdout reaches
        # EOF. The fallback must not depend on poll() observing the exit yet.
        def poll(self): return None if self.stdin else 0
        def kill(self): self.returncode = -1
        def wait(self, timeout=None): return self.poll()
        def communicate(self):
            output_dir = Path(launches[-1][launches[-1].index("--output-dir") + 1])
            output_dir.mkdir(parents=True, exist_ok=True)
            output = output_dir / "depth-preview.mp4"
            output.write_bytes(b"depth")
            payload = {"type": "result", "result": {"outputVideoPath": str(output)}}
            return (json.dumps(payload).encode() + b"\n", b"")

    monkeypatch.setattr(video_depth.subprocess, "Popen", Process)
    service._tasks["task"] = {"id": "task"}
    service._run("task", source, tmp_path / "output", lambda path: "/" + Path(path).name)

    assert "serve" in launches[0]
    if not unsupported_serve:
        assert len(launches) == 1
        assert service.get('task')['status'] == 'failed'
        assert 'CUDA out of memory' in service.get('task')['error']
        return
    assert "infer" in launches[1]
    assert service.get("task")["status"] == "done"


@pytest.mark.parametrize('change', ['model', 'environment'])
def test_persistent_worker_restarts_when_model_or_model_root_changes(tmp_path, monkeypatch, change):
    class Manager:
        selected_variant_id = 'lite'
    manager = Manager()
    service = VideoDepthTaskService(tmp_path, model_manager=manager)
    environment = {'SHIYIN_VIDEO_DEPTH_MODEL_ROOT': 'first'}
    monkeypatch.setattr(service, '_runtime', lambda: {
        'mode': 'source', 'command': ['worker'], 'cwd': tmp_path,
        'env': dict(environment), 'modelReady': True,
    })
    launches = []

    class Process:
        def __init__(self, command, **kwargs):
            launches.append(self)
            self.stdin = io.BytesIO()
            self.stderr = io.BytesIO()
            self.stopped = False
            output = Path(command[command.index('--output-dir') + 1]) / 'depth-preview.mp4'
            output.write_bytes(b'video')
            self.stdout = io.BytesIO(json.dumps({'type': 'result', 'result': {'outputVideoPath': str(output)}}).encode() + b'\n')
        def poll(self): return 0 if self.stopped else None
        def wait(self, timeout=None):
            self.stopped = True
            return 0

    monkeypatch.setattr(video_depth.subprocess, 'Popen', Process)
    try:
        for index in range(2):
            if index:
                if change == 'model':
                    manager.selected_variant_id = 'quality'
                else:
                    environment['SHIYIN_VIDEO_DEPTH_MODEL_ROOT'] = 'second'
            task_id = str(index)
            service._tasks[task_id] = {'id': task_id}
            service._run(task_id, tmp_path / 'input.mp4', tmp_path / task_id, lambda path: '/video.mp4')
            assert service.get(task_id)['status'] == 'done'
        assert len(launches) == 2
        assert launches[0].stopped
    finally:
        service.close()
