import json
import os
import sys
import tempfile
from pathlib import Path
from unittest import mock

from canvas_core import video_clip


def _install_component(root: Path, installation: str = "1.0.0-abc"):
    component = root / "system" / "components" / "video-depth-runtime"
    bin_dir = component / "installations" / installation / "runtime" / "bin"
    bin_dir.mkdir(parents=True)
    suffix = ".exe" if os.name == "nt" else ""
    (bin_dir / f"ffmpeg{suffix}").write_bytes(b"x")
    (bin_dir / f"ffprobe{suffix}").write_bytes(b"x")
    (component / "current.json").write_text(json.dumps({"installation": installation}), encoding="utf-8")
    return bin_dir


def test_falls_back_to_installed_runtime_component_when_not_on_path():
    with tempfile.TemporaryDirectory() as tmp:
        bin_dir = _install_component(Path(tmp))
        paths = mock.Mock(data_root=Path(tmp))
        with mock.patch("shutil.which", return_value=None), \
                mock.patch("canvas_core.paths.APP_PATHS", paths), \
                mock.patch.dict(os.environ, {"SHIYIN_FFMPEG_PATH": "", "SHIYIN_FFPROBE_PATH": ""}):
            tools = video_clip.resolve_video_clip_tools()
        assert tools.ready
        assert Path(tools.ffmpeg).parent == bin_dir


def test_path_ffmpeg_wins_over_runtime_component():
    with tempfile.TemporaryDirectory() as tmp:
        _install_component(Path(tmp))
        paths = mock.Mock(data_root=Path(tmp))
        with mock.patch("shutil.which", side_effect=lambda name: f"C:/tools/{name}.exe"), \
                mock.patch("canvas_core.paths.APP_PATHS", paths):
            tools = video_clip.resolve_video_clip_tools()
        assert tools.ffmpeg == "C:/tools/ffmpeg.exe"


def test_explicit_environ_never_uses_runtime_component():
    with tempfile.TemporaryDirectory() as tmp:
        _install_component(Path(tmp))
        paths = mock.Mock(data_root=Path(tmp))
        with mock.patch("shutil.which", return_value=None), mock.patch("canvas_core.paths.APP_PATHS", paths):
            tools = video_clip.resolve_video_clip_tools({})
        assert not tools.ffmpeg and not tools.ffprobe


def test_missing_or_unsafe_component_marker_is_ignored():
    with tempfile.TemporaryDirectory() as tmp:
        component = Path(tmp) / "system" / "components" / "video-depth-runtime"
        component.mkdir(parents=True)
        (component / "current.json").write_text(json.dumps({"installation": "../escape"}), encoding="utf-8")
        paths = mock.Mock(data_root=Path(tmp))
        with mock.patch("shutil.which", return_value=None), mock.patch("canvas_core.paths.APP_PATHS", paths):
            assert video_clip.resolve_video_clip_tools().ffmpeg == ""
