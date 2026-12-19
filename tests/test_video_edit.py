from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from canvas_core.video_clip import probe_video, resolve_video_clip_tools
from canvas_core.video_edit import (
    VideoEditError,
    _parse_win32_open_filenames_buffer,
    build_video_edit_command,
    ensure_preview_proxy,
    extract_audio_waveform,
    normalize_timeline_clips,
    probe_media,
    register_in_place_media,
    render_video_edit,
    resolve_edit_dimensions,
    resolve_edit_fps,
    resolve_in_place_media_path,
)


def _generate_test_video(
    ffmpeg: str,
    target: Path,
    *,
    width: int = 320,
    height: int = 180,
    duration: float = 1.5,
    color: str = "blue",
    with_audio: bool = True,
    fps: int = 24,
) -> Path:
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"color=c={color}:s={width}x{height}:d={duration}:r={fps}",
    ]
    if with_audio:
        cmd.extend(["-f", "lavfi", "-i", f"sine=frequency=440:duration={duration}"])
        cmd.extend(["-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "96k"])
    else:
        cmd.extend(["-map", "0:v:0", "-an"])
    cmd.extend(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(target)])
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    assert res.returncode == 0, f"failed to generate test video: {res.stderr}"
    return target


def test_normalize_and_build_command_handles_mixed_audio_and_speed():
    probes = {
        "/a.mp4": {"duration": 5.0, "width": 1920, "height": 1080, "fps": 30.0, "audio": True},
        "/b.mp4": {"duration": 4.0, "width": 1080, "height": 1920, "fps": 24.0, "audio": False},
    }
    clips = normalize_timeline_clips(
        [
            {"source_path": "/a.mp4", "in_point": 1.0, "out_point": 3.0, "speed": 2.0, "volume": 0.8},
            {"source_path": "/b.mp4", "in_point": 0.0, "out_point": None, "speed": 1.0, "muted": False},
        ],
        probes,
    )
    assert len(clips) == 2
    assert clips[0]["output_duration"] == pytest.approx(1.0)
    assert clips[1]["output_duration"] == pytest.approx(4.0)
    assert resolve_edit_dimensions(clips, "720p") == (1280, 720)
    assert resolve_edit_fps(clips, 30) == 30

    tools = resolve_video_clip_tools({"SHIYIN_FFMPEG_PATH": "", "SHIYIN_FFPROBE_PATH": ""})
    # Fake tools for pure command construction test
    from canvas_core.video_clip import VideoClipTools

    cmd = build_video_edit_command(
        VideoClipTools(ffmpeg="ffmpeg", ffprobe="ffprobe"),
        clips,
        "/out.mp4",
        width=1280,
        height=720,
        fps=30,
    )
    fc_idx = cmd.index("-filter_complex") + 1
    fc = cmd[fc_idx]
    assert "atempo=2.000000" in fc
    assert "volume=0.8000" in fc
    assert "anullsrc=channel_layout=stereo:sample_rate=48000" in fc
    assert "concat=n=2:v=1:a=1[vout][vaudio]" in fc
    assert "[vaudio]anull[aout]" in fc


def test_normalize_rejects_empty_or_too_short_clips():
    with pytest.raises(VideoEditError):
        normalize_timeline_clips([], {})
    probes = {"/a.mp4": {"duration": 2.0, "width": 640, "height": 360, "fps": 30.0, "audio": True}}
    with pytest.raises(VideoEditError):
        normalize_timeline_clips([{"source_path": "/a.mp4", "in_point": 1.0, "out_point": 1.01}], probes)


def test_render_video_edit_real_ffmpeg_concat_and_trim(tmp_path: Path):
    tools = resolve_video_clip_tools()
    if not tools.ready:
        pytest.skip("FFmpeg/FFprobe not available in test environment")

    v1 = _generate_test_video(tools.ffmpeg, tmp_path / "clip1.mp4", width=320, height=180, duration=1.5, color="red", with_audio=True)
    v2 = _generate_test_video(tools.ffmpeg, tmp_path / "clip2.mp4", width=180, height=320, duration=1.2, color="green", with_audio=False)

    out_root = tmp_path / "generated"
    result = render_video_edit(
        [
            {"source_path": str(v1), "in_point": 0.2, "out_point": 1.2, "speed": 1.0, "volume": 1.0},
            {"source_path": str(v2), "in_point": 0.0, "out_point": 1.0, "speed": 1.0, "volume": 1.0},
            {"source_path": str(v1), "in_point": 0.5, "out_point": 1.5, "speed": 2.0, "muted": True},
        ],
        out_root,
        "canvas_test_edit",
        resolution="original",
        fps=24,
        tools=tools,
    )

    out_path = Path(result["path"])
    assert out_path.is_file()
    assert result["clip_count"] == 3
    assert result["width"] == 320
    assert result["height"] == 180
    # Expected duration: 1.0 + 1.0 + 0.5 = 2.5s (allow codec framing tolerance)
    assert 2.2 <= result["duration"] <= 2.9

    probed = probe_video(out_path, tools)
    assert probed["width"] == 320
    assert probed["height"] == 180
    assert probed["audio"] is True


def _generate_pro_video(ffmpeg: str, target: Path, codec: str, duration: float = 1.0) -> Path:
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", f"color=c=navy:s=320x180:d={duration}:r=24",
        "-f", "lavfi", "-i", f"sine=frequency=520:duration={duration}",
        "-map", "0:v:0", "-map", "1:a:0",
    ]
    if codec == "prores":
        cmd.extend(["-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le", "-c:a", "pcm_s16le"])
    elif codec == "dnxhr":
        cmd.extend(["-c:v", "dnxhd", "-profile:v", "dnxhr_hq", "-pix_fmt", "yuv422p", "-c:a", "pcm_s16le"])
    cmd.append(str(target))
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    assert res.returncode == 0, f"failed to generate {codec}: {res.stderr}"
    return target


def _generate_audio(ffmpeg: str, target: Path, fmt: str, duration: float = 1.2, freq: int = 440) -> Path:
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", f"sine=frequency={freq}:duration={duration}",
    ]
    if fmt == "flac":
        cmd.extend(["-c:a", "flac"])
    elif fmt == "wav":
        cmd.extend(["-c:a", "pcm_s16le"])
    elif fmt == "mp3":
        cmd.extend(["-c:a", "libmp3lame", "-b:a", "128k"])
    elif fmt == "ogg":
        cmd.extend(["-c:a", "libvorbis"])
    cmd.append(str(target))
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    assert res.returncode == 0, f"failed to generate {fmt}: {res.stderr}"
    return target


def test_prores_dnxhr_and_pro_audio_in_place_waveform_and_mix(tmp_path: Path):
    tools = resolve_video_clip_tools()
    if not tools.ready:
        pytest.skip("FFmpeg/FFprobe not available")

    prores_mov = _generate_pro_video(tools.ffmpeg, tmp_path / "master_prores.mov", "prores", 1.2)
    dnxhr_mov = _generate_pro_video(tools.ffmpeg, tmp_path / "master_dnxhr.mov", "dnxhr", 1.0)
    flac_file = _generate_audio(tools.ffmpeg, tmp_path / "bgm.flac", "flac", 1.5, 660)
    wav_file = _generate_audio(tools.ffmpeg, tmp_path / "sfx.wav", "wav", 0.8, 880)

    data_root = tmp_path / "data"
    registered = register_in_place_media(data_root, [prores_mov, dnxhr_mov, flac_file, wav_file], tools=tools)
    assert len(registered) == 4
    assert all(item["ok"] and item["in_place"] for item in registered)

    # Verify zero-copy in-place resolution points to exact original file
    assert resolve_in_place_media_path(data_root, registered[0]["ref_id"]) == prores_mov.resolve()
    assert registered[0]["video_codec"] == "prores"
    assert registered[0]["needs_preview_proxy"] is True
    assert registered[1]["video_codec"] == "dnxhd"
    assert registered[1]["needs_preview_proxy"] is True
    assert registered[2]["media_kind"] == "audio"
    assert registered[2]["audio_codec"] == "flac"
    assert registered[3]["media_kind"] == "audio"

    # Verify proxy generation works for ProRes
    proxy = ensure_preview_proxy(prores_mov, data_root, registered[0]["ref_id"], media_kind="video", tools=tools)
    assert proxy.is_file() and proxy.stat().st_size > 0
    assert probe_media(proxy, tools)["video_codec"] == "h264"

    # Verify waveform extraction for both ProRes video audio and FLAC audio
    wf_video = extract_audio_waveform(prores_mov, buckets=64, tools=tools)
    assert wf_video["has_audio"] is True
    assert len(wf_video["peaks"]) == 64
    assert max(wf_video["peaks"]) > 0.5

    wf_flac = extract_audio_waveform(flac_file, buckets=64, tools=tools)
    assert wf_flac["has_audio"] is True
    assert len(wf_flac["peaks"]) == 64
    assert max(wf_flac["peaks"]) > 0.5

    # Verify multi-track render mixing ProRes + DNxHR + FLAC (delayed 0.4s) + WAV, exporting ProRes 422!
    out_root = tmp_path / "generated"
    res = render_video_edit(
        [
            {"source_path": str(prores_mov), "in_point": 0.0, "out_point": 1.0, "speed": 1.0, "volume": 0.8},
            {"source_path": str(dnxhr_mov), "in_point": 0.0, "out_point": 0.8, "speed": 1.0, "volume": 1.0},
        ],
        out_root,
        "canvas_pro_mix",
        audio_clips=[
            {"source_path": str(flac_file), "start_time": 0.4, "in_point": 0.0, "out_point": 1.2, "speed": 1.0, "volume": 0.6},
            {"source_path": str(wav_file), "start_time": 0.1, "in_point": 0.0, "out_point": 0.6, "speed": 1.0, "volume": 0.5},
        ],
        resolution="original",
        fps=24,
        codec="prores_422",
        tools=tools,
    )
    out_file = Path(res["path"])
    assert out_file.is_file() and out_file.suffix == ".mov"
    assert res["audio_clip_count"] == 2
    out_meta = probe_media(out_file, tools)
    assert out_meta["video_codec"] == "prores"
    assert out_meta["audio"] is True
    assert 1.5 <= out_meta["duration"] <= 2.2


def test_parse_win32_open_filenames_buffer():
    assert _parse_win32_open_filenames_buffer("") == []
    assert _parse_win32_open_filenames_buffer(r"D:\media\master.mov") == [r"D:\media\master.mov"]
    multi = _parse_win32_open_filenames_buffer("D:\\media\x00clip1.mov\x00bgm.flac")
    assert multi == [str(Path(r"D:\media") / "clip1.mov"), str(Path(r"D:\media") / "bgm.flac")]
