from __future__ import annotations

import array
import hashlib
import json
import math
import os
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

from .video_clip import (
    VideoClipError,
    VideoClipTools,
    _WINDOWS_CREATE_NO_WINDOW,
    _finite_number,
    _frame_rate,
    _safe_id,
    output_dimensions,
    probe_video,
    resolve_video_clip_tools,
)


class VideoEditError(VideoClipError):
    pass


_ALLOWED_RESOLUTIONS = {"auto", "original", "1080p", "720p"}
_ALLOWED_CODECS = {"h264", "prores_422", "prores_422_hq", "dnxhr_hq"}
_MIN_CLIP_DURATION = 0.05
_MIN_SPEED = 0.25
_MAX_SPEED = 4.0
_MIN_VOLUME = 0.0
_MAX_VOLUME = 2.0

VIDEO_EXTENSIONS = {
    ".mp4", ".mov", ".mxf", ".mkv", ".avi", ".webm",
    ".m4v", ".ts", ".mts", ".m2ts", ".mpg", ".mpeg", ".flv", ".wmv",
}
AUDIO_EXTENSIONS = {
    ".flac", ".wav", ".mp3", ".ogg", ".oga", ".opus",
    ".aac", ".m4a", ".aif", ".aiff", ".wma",
}
SUPPORTED_MEDIA_EXTENSIONS = VIDEO_EXTENSIONS | AUDIO_EXTENSIONS

_BROWSER_NATIVE_VIDEO_CODECS = {"h264", "vp8", "vp9", "av1"}
_BROWSER_NATIVE_VIDEO_CONTAINERS = {".mp4", ".m4v", ".webm", ".mov"}
_PROXY_REQUIRED_CODECS = {"prores", "dnxhd", "mjpeg", "rawvideo", "v210", "cfhd", "cineform", "utvideo"}
_BROWSER_NATIVE_AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".oga", ".flac", ".aac", ".m4a", ".opus"}

_REFS_LOCK = threading.Lock()
_WAVEFORM_CACHE: dict[tuple[str, int, int, int], dict[str, Any]] = {}
_WAVEFORM_CACHE_LOCK = threading.Lock()
_PROXY_LOCK = threading.Lock()


def canvas_edit_directory(media_generated_root: str | Path, canvas_id: str) -> Path:
    clean_canvas_id = _safe_id(canvas_id, "画布 ID")
    root = Path(media_generated_root).resolve()
    target = (root / "canvases" / clean_canvas_id / "video-edits").resolve()
    if root not in target.parents:
        raise VideoEditError("画布视频剪辑目录无效。")
    return target


def _refs_store_path(data_root: str | Path) -> Path:
    path = Path(data_root).resolve() / "system" / "video-edit-refs.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def _load_refs_map(data_root: str | Path) -> dict[str, dict[str, Any]]:
    store = _refs_store_path(data_root)
    if not store.is_file():
        return {}
    try:
        data = json.loads(store.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _save_refs_map(data_root: str | Path, mapping: Mapping[str, Any]) -> None:
    store = _refs_store_path(data_root)
    tmp = store.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(mapping, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, store)


def _needs_browser_preview_proxy(path: Path, video_codec: str, pix_fmt: str) -> bool:
    ext = path.suffix.lower()
    codec = str(video_codec or "").strip().lower()
    pix = str(pix_fmt or "").strip().lower()
    if codec in _PROXY_REQUIRED_CODECS:
        return True
    if ext not in _BROWSER_NATIVE_VIDEO_CONTAINERS:
        return True
    if codec and codec not in _BROWSER_NATIVE_VIDEO_CODECS:
        return True
    if "10le" in pix or "10be" in pix or "12le" in pix or "422" in pix or "444" in pix:
        return True
    return False


def parse_media_probe(payload: str | Mapping[str, Any], source_path: str | Path | None = None) -> dict[str, Any]:
    try:
        data = json.loads(payload) if isinstance(payload, str) else dict(payload)
    except (json.JSONDecodeError, TypeError, ValueError) as exc:
        raise VideoEditError("无法解析媒体文件信息。") from exc

    streams = data.get("streams") if isinstance(data.get("streams"), list) else []
    fmt = data.get("format") if isinstance(data.get("format"), Mapping) else {}
    video = next(
        (
            item for item in streams
            if isinstance(item, Mapping)
            and item.get("codec_type") == "video"
            and not bool((item.get("disposition") or {}).get("attached_pic"))
        ),
        None,
    )
    audio = next(
        (item for item in streams if isinstance(item, Mapping) and item.get("codec_type") == "audio"),
        None,
    )
    if not video and not audio:
        raise VideoEditError("文件中没有可用的视频或音频轨道。")

    fmt_duration = _finite_number(fmt.get("duration"))
    size = int(_finite_number(fmt.get("size")))
    audio_codec = str(audio.get("codec_name") or "") if audio else ""
    audio_channels = int(_finite_number(audio.get("channels"))) if audio else 0
    audio_sample_rate = int(_finite_number(audio.get("sample_rate"))) if audio else 0

    if video:
        width = int(_finite_number(video.get("width")))
        height = int(_finite_number(video.get("height")))
        duration = _finite_number(video.get("duration")) or fmt_duration
        if width <= 0 or height <= 0 or duration <= 0:
            raise VideoEditError("视频缺少有效的分辨率或时长信息。")
        tags = video.get("tags") if isinstance(video.get("tags"), Mapping) else {}
        rotation = int(_finite_number(tags.get("rotate")))
        for side_data in video.get("side_data_list") or []:
            if isinstance(side_data, Mapping) and side_data.get("rotation") is not None:
                rotation = int(_finite_number(side_data.get("rotation")))
                break
        if abs(rotation) % 180 == 90:
            width, height = height, width
        video_codec = str(video.get("codec_name") or "")
        pix_fmt = str(video.get("pix_fmt") or "")
        needs_proxy = (
            _needs_browser_preview_proxy(Path(source_path), video_codec, pix_fmt)
            if source_path is not None
            else (video_codec.lower() in _PROXY_REQUIRED_CODECS)
        )
        return {
            "media_kind": "video",
            "duration": duration,
            "width": width,
            "height": height,
            "fps": _frame_rate(video.get("avg_frame_rate") or video.get("r_frame_rate")),
            "video_codec": video_codec,
            "pix_fmt": pix_fmt,
            "audio": bool(audio),
            "audio_codec": audio_codec,
            "audio_channels": audio_channels,
            "audio_sample_rate": audio_sample_rate,
            "rotation": rotation,
            "size": size,
            "needs_preview_proxy": needs_proxy,
        }

    # Audio-only media (FLAC, WAV, MP3, OGG, AIFF, AAC, etc.)
    duration = _finite_number(audio.get("duration")) or fmt_duration
    if duration <= 0:
        raise VideoEditError("音频缺少有效的时长信息。")
    ext = Path(source_path).suffix.lower() if source_path is not None else ""
    needs_proxy = bool(ext and ext not in _BROWSER_NATIVE_AUDIO_EXTS)
    return {
        "media_kind": "audio",
        "duration": duration,
        "width": 0,
        "height": 0,
        "fps": 0.0,
        "video_codec": "",
        "pix_fmt": "",
        "audio": True,
        "audio_codec": audio_codec,
        "audio_channels": audio_channels,
        "audio_sample_rate": audio_sample_rate,
        "rotation": 0,
        "size": size,
        "needs_preview_proxy": needs_proxy,
    }


def probe_media(
    path: str | Path,
    tools: VideoClipTools | None = None,
    runner: Callable[..., Any] = subprocess.run,
) -> dict[str, Any]:
    source = Path(path)
    if not source.is_file():
        raise VideoEditError("源媒体文件不存在。")
    resolved = tools or resolve_video_clip_tools()
    if not resolved.ffprobe:
        raise VideoEditError("未检测到 ffprobe，请安装 FFmpeg 或配置 SHIYIN_FFPROBE_PATH。")
    result = runner(
        [
            resolved.ffprobe,
            "-v", "error",
            "-show_streams",
            "-show_format",
            "-of", "json",
            str(source),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        shell=False,
        timeout=60,
        creationflags=_WINDOWS_CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    if result.returncode != 0:
        raise VideoEditError((result.stderr or "无法读取媒体文件信息。").strip())
    return parse_media_probe(result.stdout, source_path=source)


def register_in_place_media(
    data_root: str | Path,
    raw_paths: Sequence[str | Path],
    tools: VideoClipTools | None = None,
    runner: Callable[..., Any] = subprocess.run,
) -> list[dict[str, Any]]:
    """Register local files by absolute path without copying them."""
    resolved_tools = tools or resolve_video_clip_tools()
    items: list[dict[str, Any]] = []
    with _REFS_LOCK:
        mapping = _load_refs_map(data_root)
        path_to_id = {
            str(entry.get("path") or ""): ref_id
            for ref_id, entry in mapping.items()
            if isinstance(entry, Mapping) and entry.get("path")
        }
        changed = False
        for raw in raw_paths:
            text = str(raw or "").strip().strip('"').strip("'")
            if not text:
                continue
            p = Path(text).expanduser()
            if not p.is_file():
                items.append({"ok": False, "path": text, "error": "文件不存在或无法访问。"})
                continue
            resolved_path = p.resolve()
            ext = resolved_path.suffix.lower()
            if ext not in SUPPORTED_MEDIA_EXTENSIONS:
                items.append({"ok": False, "path": str(resolved_path), "error": f"暂不支持的媒体格式：{ext or '未知'}"})
                continue
            try:
                meta = probe_media(resolved_path, resolved_tools, runner=runner)
            except VideoEditError as exc:
                items.append({"ok": False, "path": str(resolved_path), "error": str(exc)})
                continue
            key = str(resolved_path)
            ref_id = path_to_id.get(key)
            if not ref_id:
                digest = hashlib.sha1(key.lower().encode("utf-8")).hexdigest()[:16]
                ref_id = f"ref_{digest}"
                mapping[ref_id] = {
                    "path": key,
                    "name": resolved_path.name,
                    "media_kind": meta["media_kind"],
                    "registered_at": time.time(),
                }
                path_to_id[key] = ref_id
                changed = True
            source_url = f"/api/canvas-tools/video-edit/media/{ref_id}"
            preview_url = (
                f"/api/canvas-tools/video-edit/preview/{ref_id}"
                if meta.get("needs_preview_proxy")
                else source_url
            )
            items.append(
                {
                    "ok": True,
                    "ref_id": ref_id,
                    "in_place": True,
                    "local_path": key,
                    "name": resolved_path.name,
                    "url": source_url,
                    "preview_url": preview_url,
                    **meta,
                }
            )
        if changed:
            _save_refs_map(data_root, mapping)
    return items


def resolve_in_place_media_path(data_root: str | Path, ref_id: str) -> Path:
    clean_id = _safe_id(ref_id, "媒体引用 ID")
    with _REFS_LOCK:
        mapping = _load_refs_map(data_root)
        entry = mapping.get(clean_id)
    if not isinstance(entry, Mapping) or not entry.get("path"):
        raise VideoEditError("未找到对应的原位引用素材，可能已被移除。")
    target = Path(str(entry["path"]))
    if not target.is_file():
        raise VideoEditError(f"原位引用素材已离线或被移动：{target.name}")
    return target


def ensure_preview_proxy(
    source_path: str | Path,
    data_root: str | Path,
    ref_id: str,
    *,
    media_kind: str = "video",
    tools: VideoClipTools | None = None,
    runner: Callable[..., Any] = subprocess.run,
) -> Path:
    """Create a lightweight cached preview proxy for pro codecs (ProRes/DNxHR/MXF/AIFF)."""
    source = Path(source_path)
    if not source.is_file():
        raise VideoEditError("源媒体文件不存在。")
    resolved = tools or resolve_video_clip_tools()
    if not resolved.ffmpeg:
        raise VideoEditError("未检测到 ffmpeg，无法生成预览代理。")
    stat = source.stat()
    clean_id = _safe_id(ref_id, "媒体引用 ID")
    cache_dir = Path(data_root).resolve() / "cache" / "video-edit-proxies"
    cache_dir.mkdir(parents=True, exist_ok=True)
    ext = ".m4a" if media_kind == "audio" else ".mp4"
    proxy_path = cache_dir / f"{clean_id}_{stat.st_mtime_ns}_{stat.st_size}{ext}"
    if proxy_path.is_file() and proxy_path.stat().st_size > 0:
        return proxy_path

    with _PROXY_LOCK:
        if proxy_path.is_file() and proxy_path.stat().st_size > 0:
            return proxy_path
        partial = cache_dir / f".{clean_id}.{uuid.uuid4().hex}.partial{ext}"
        if media_kind == "audio":
            cmd = [
                resolved.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                "-i", str(source),
                "-vn", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                "-movflags", "+faststart",
                str(partial),
            ]
        else:
            cmd = [
                resolved.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                "-i", str(source),
                "-map", "0:v:0", "-map", "0:a?",
                "-vf", "scale='min(960,iw)':-2:flags=fast_bilinear,format=yuv420p",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26",
                "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
                "-movflags", "+faststart",
                str(partial),
            ]
        try:
            res = runner(
                cmd,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                shell=False,
                timeout=300,
                creationflags=_WINDOWS_CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            if res.returncode != 0 or not partial.is_file() or partial.stat().st_size <= 0:
                raise VideoEditError((res.stderr or "生成专业格式预览代理失败。").strip())
            os.replace(partial, proxy_path)
        finally:
            partial.unlink(missing_ok=True)
    return proxy_path


def extract_audio_waveform(
    source_path: str | Path,
    *,
    buckets: int = 240,
    tools: VideoClipTools | None = None,
    runner: Callable[..., Any] = subprocess.run,
) -> dict[str, Any]:
    """Extract normalized audio waveform peak buckets in [0.0, 1.0] via FFmpeg."""
    source = Path(source_path)
    if not source.is_file():
        raise VideoEditError("源媒体文件不存在。")
    resolved = tools or resolve_video_clip_tools()
    if not resolved.ready:
        raise VideoEditError("未检测到 FFmpeg/FFprobe，无法提取音频波形。")
    clean_buckets = max(32, min(1000, int(buckets or 240)))
    stat = source.stat()
    cache_key = (str(source.resolve()), stat.st_mtime_ns, stat.st_size, clean_buckets)
    with _WAVEFORM_CACHE_LOCK:
        cached = _WAVEFORM_CACHE.get(cache_key)
        if cached is not None:
            return dict(cached)

    meta = probe_media(source, resolved, runner=runner)
    duration = float(meta.get("duration") or 0.0)
    if not meta.get("audio"):
        result = {"has_audio": False, "duration": duration, "peaks": []}
        with _WAVEFORM_CACHE_LOCK:
            _WAVEFORM_CACHE[cache_key] = result
        return dict(result)

    cmd = [
        resolved.ffmpeg,
        "-hide_banner", "-loglevel", "error", "-nostdin",
        "-i", str(source),
        "-vn", "-ac", "1", "-ar", "8000",
        "-f", "s16le", "pipe:1",
    ]
    res = runner(
        cmd,
        capture_output=True,
        shell=False,
        timeout=120,
        creationflags=_WINDOWS_CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    if res.returncode != 0:
        raise VideoEditError("提取音频波形失败。")
    raw_bytes = res.stdout or b""
    usable_len = len(raw_bytes) - (len(raw_bytes) % 2)
    if usable_len <= 0:
        peaks = [0.0] * clean_buckets
    else:
        samples = array.array("h")
        samples.frombytes(raw_bytes[:usable_len])
        total = len(samples)
        step = max(1, total / clean_buckets)
        peaks_raw: list[float] = []
        max_peak = 0.0
        for i in range(clean_buckets):
            start_idx = int(i * step)
            end_idx = min(total, max(start_idx + 1, int((i + 1) * step)))
            if start_idx >= total:
                peaks_raw.append(0.0)
                continue
            chunk = samples[start_idx:end_idx]
            lo = min(chunk)
            hi = max(chunk)
            val = max(abs(lo), abs(hi)) / 32768.0
            if val > max_peak:
                max_peak = val
            peaks_raw.append(val)
        # Mild normalization so quiet dialogue is still clearly readable while preserving dynamics
        gain = 1.0 / max_peak if max_peak > 0.02 else 1.0
        peaks = [round(min(1.0, v * gain), 3) for v in peaks_raw]

    result = {"has_audio": True, "duration": duration, "peaks": peaks}
    with _WAVEFORM_CACHE_LOCK:
        if len(_WAVEFORM_CACHE) > 256:
            _WAVEFORM_CACHE.clear()
        _WAVEFORM_CACHE[cache_key] = result
    return dict(result)


def _parse_win32_open_filenames_buffer(raw_text: str) -> list[str]:
    """Parse null-separated buffer returned by Win32 GetOpenFileNameW (OFN_ALLOWMULTISELECT)."""
    parts = [segment for segment in raw_text.split("\x00") if segment]
    if not parts:
        return []
    if len(parts) == 1:
        return [parts[0]]
    directory = parts[0]
    return [str(Path(directory) / name) for name in parts[1:]]


def _pick_local_media_files_win32() -> list[str]:
    import ctypes
    from ctypes import wintypes

    class OPENFILENAMEW(ctypes.Structure):
        _fields_ = [
            ("lStructSize", wintypes.DWORD),
            ("hwndOwner", wintypes.HWND),
            ("hInstance", wintypes.HINSTANCE),
            ("lpstrFilter", wintypes.LPCWSTR),
            ("lpstrCustomFilter", wintypes.LPWSTR),
            ("nMaxCustFilter", wintypes.DWORD),
            ("nFilterIndex", wintypes.DWORD),
            ("lpstrFile", wintypes.LPWSTR),
            ("nMaxFile", wintypes.DWORD),
            ("lpstrFileTitle", wintypes.LPWSTR),
            ("nMaxFileTitle", wintypes.DWORD),
            ("lpstrInitialDir", wintypes.LPCWSTR),
            ("lpstrTitle", wintypes.LPCWSTR),
            ("Flags", wintypes.DWORD),
            ("nFileOffset", wintypes.WORD),
            ("nFileExtension", wintypes.WORD),
            ("lpstrDefExt", wintypes.LPCWSTR),
            ("lCustData", wintypes.LPARAM),
            ("lpfnHook", wintypes.LPVOID),
            ("lpTemplateName", wintypes.LPCWSTR),
            ("pvReserved", wintypes.LPVOID),
            ("dwReserved", wintypes.DWORD),
            ("FlagsEx", wintypes.DWORD),
        ]

    OFN_ALLOWMULTISELECT = 0x00000200
    OFN_PATHMUSTEXIST = 0x00000800
    OFN_FILEMUSTEXIST = 0x00001000
    OFN_NOCHANGEDIR = 0x00000008
    OFN_EXPLORER = 0x00080000

    filter_str = (
        "音视频素材 (ProRes/DNxHR/MP4/MOV/MXF/FLAC/WAV/MP3/OGG)\0"
        "*.mp4;*.mov;*.mxf;*.mkv;*.avi;*.webm;*.m4v;*.ts;*.mts;*.m2ts;*.flac;*.wav;*.mp3;*.ogg;*.oga;*.opus;*.aac;*.m4a;*.aif;*.aiff\0"
        "专业与常规视频\0*.mp4;*.mov;*.mxf;*.mkv;*.avi;*.webm;*.m4v;*.ts;*.mts;*.m2ts\0"
        "专业与常规音频\0*.flac;*.wav;*.mp3;*.ogg;*.oga;*.opus;*.aac;*.m4a;*.aif;*.aiff\0"
        "所有文件 (*.*)\0*.*\0\0"
    )

    buffer_size = 65536
    file_buffer = ctypes.create_unicode_buffer(buffer_size)
    user32 = ctypes.windll.user32
    comdlg32 = ctypes.windll.comdlg32
    ole32 = ctypes.windll.ole32

    ofn = OPENFILENAMEW()
    ofn.lStructSize = ctypes.sizeof(OPENFILENAMEW)
    ofn.hwndOwner = user32.GetForegroundWindow()
    ofn.lpstrFilter = filter_str
    ofn.nFilterIndex = 1
    ofn.lpstrFile = ctypes.cast(file_buffer, wintypes.LPWSTR)
    ofn.nMaxFile = buffer_size
    ofn.lpstrTitle = "导入视频或音频素材（原位引用，不拷贝）"
    ofn.Flags = (
        OFN_EXPLORER
        | OFN_ALLOWMULTISELECT
        | OFN_FILEMUSTEXIST
        | OFN_PATHMUSTEXIST
        | OFN_NOCHANGEDIR
    )

    co_init_hr = ole32.CoInitializeEx(None, 0x2)  # COINIT_APARTMENTTHREADED
    try:
        ok = comdlg32.GetOpenFileNameW(ctypes.byref(ofn))
        if not ok:
            err_code = comdlg32.CommDlgExtendedError()
            if err_code == 0:
                return []
            raise VideoEditError(f"打开文件选择窗口失败（错误码 0x{err_code:X}）。")
        # Read up to the double-null terminator
        raw = ctypes.wstring_at(file_buffer, buffer_size)
        end_pos = raw.find("\x00\x00")
        trimmed = raw[:end_pos] if end_pos >= 0 else raw.rstrip("\x00")
        return _parse_win32_open_filenames_buffer(trimmed)
    finally:
        if co_init_hr in (0, 1):
            ole32.CoUninitialize()


def pick_local_media_files_dialog() -> list[str]:
    """Open native OS multi-file picker without external GUI dependencies."""
    if os.name == "nt":
        return _pick_local_media_files_win32()
    raise VideoEditError("当前系统暂不支持内置文件选择窗口，请直接拖入文件。")


def _atempo_chain(speed: float) -> str:
    """Build FFmpeg atempo filter chain supporting speeds outside [0.5, 2.0]."""
    remaining = max(_MIN_SPEED, min(_MAX_SPEED, float(speed)))
    factors: list[float] = []
    while remaining > 2.0:
        factors.append(2.0)
        remaining /= 2.0
    while remaining < 0.5:
        factors.append(0.5)
        remaining /= 0.5
    factors.append(remaining)
    return ",".join(f"atempo={factor:.6f}" for factor in factors if abs(factor - 1.0) > 1e-4)


def normalize_timeline_clips(
    clips: Sequence[Mapping[str, Any]],
    probes_by_path: Mapping[str, Mapping[str, Any]],
) -> list[dict[str, Any]]:
    if not clips:
        raise VideoEditError("时间线上没有可导出的视频片段。")
    normalized: list[dict[str, Any]] = []
    for index, raw in enumerate(clips):
        if not isinstance(raw, Mapping):
            raise VideoEditError(f"第 {index + 1} 个视频片段格式无效。")
        source_path = str(raw.get("source_path") or "").strip()
        if not source_path:
            raise VideoEditError(f"第 {index + 1} 个视频片段缺少源文件路径。")
        meta = probes_by_path.get(source_path)
        if not meta:
            raise VideoEditError(f"第 {index + 1} 个视频片段缺少元数据。")
        source_duration = _finite_number(meta.get("duration"), 0.0)
        if source_duration <= 0:
            raise VideoEditError(f"第 {index + 1} 个视频片段时长无效。")

        in_point = _finite_number(raw.get("in_point"), 0.0)
        raw_out = raw.get("out_point")
        out_point = source_duration if raw_out is None or raw_out == "" else _finite_number(raw_out, source_duration)

        in_point = max(0.0, min(source_duration, in_point))
        out_point = max(0.0, min(source_duration, out_point))
        if out_point - in_point < _MIN_CLIP_DURATION:
            raise VideoEditError(f"第 {index + 1} 个视频片段有效时长过短（至少 {_MIN_CLIP_DURATION:.2f} 秒）。")

        speed = _finite_number(raw.get("speed"), 1.0)
        if speed <= 0:
            speed = 1.0
        speed = max(_MIN_SPEED, min(_MAX_SPEED, speed))

        volume = _finite_number(raw.get("volume"), 1.0)
        volume = max(_MIN_VOLUME, min(_MAX_VOLUME, volume))
        muted = bool(raw.get("muted", False)) or volume <= 1e-4

        output_duration = (out_point - in_point) / speed
        normalized.append(
            {
                "source_path": source_path,
                "in_point": in_point,
                "out_point": out_point,
                "speed": speed,
                "volume": 0.0 if muted else volume,
                "muted": muted,
                "has_audio": bool(meta.get("audio")),
                "output_duration": output_duration,
                "width": int(_finite_number(meta.get("width"), 0)),
                "height": int(_finite_number(meta.get("height"), 0)),
                "fps": _finite_number(meta.get("fps"), 30.0),
            }
        )
    return normalized


def normalize_audio_clips(
    audio_clips: Sequence[Mapping[str, Any]] | None,
    probes_by_path: Mapping[str, Mapping[str, Any]],
) -> list[dict[str, Any]]:
    if not audio_clips:
        return []
    normalized: list[dict[str, Any]] = []
    for index, raw in enumerate(audio_clips):
        if not isinstance(raw, Mapping):
            continue
        source_path = str(raw.get("source_path") or "").strip()
        if not source_path:
            continue
        meta = probes_by_path.get(source_path)
        if not meta or not meta.get("audio"):
            continue
        source_duration = _finite_number(meta.get("duration"), 0.0)
        if source_duration <= 0:
            continue
        in_point = max(0.0, min(source_duration, _finite_number(raw.get("in_point"), 0.0)))
        raw_out = raw.get("out_point")
        out_point = source_duration if raw_out is None or raw_out == "" else _finite_number(raw_out, source_duration)
        out_point = max(0.0, min(source_duration, out_point))
        if out_point - in_point < _MIN_CLIP_DURATION:
            continue
        speed = _finite_number(raw.get("speed"), 1.0)
        if speed <= 0:
            speed = 1.0
        speed = max(_MIN_SPEED, min(_MAX_SPEED, speed))
        volume = max(_MIN_VOLUME, min(_MAX_VOLUME, _finite_number(raw.get("volume"), 1.0)))
        muted = bool(raw.get("muted", False)) or volume <= 1e-4
        if muted:
            continue
        start_time = max(0.0, _finite_number(raw.get("start_time"), 0.0))
        output_duration = (out_point - in_point) / speed
        normalized.append(
            {
                "source_path": source_path,
                "start_time": start_time,
                "in_point": in_point,
                "out_point": out_point,
                "speed": speed,
                "volume": volume,
                "muted": False,
                "output_duration": output_duration,
            }
        )
    return normalized


def resolve_edit_dimensions(
    clips: Sequence[Mapping[str, Any]],
    resolution: str = "auto",
) -> tuple[int, int]:
    preset = str(resolution or "auto").strip().lower()
    if preset not in _ALLOWED_RESOLUTIONS:
        raise VideoEditError("导出分辨率仅支持 auto、original、1080p 或 720p。")
    first = clips[0]
    width = int(_finite_number(first.get("width"), 1920)) or 1920
    height = int(_finite_number(first.get("height"), 1080)) or 1080
    effective_preset = "1080p" if preset == "auto" else preset
    return output_dimensions(width, height, effective_preset)


def resolve_edit_fps(
    clips: Sequence[Mapping[str, Any]],
    fps: float | int | None = None,
) -> int:
    if fps is not None and str(fps).strip() != "":
        value = int(round(_finite_number(fps, 30.0)))
        return max(15, min(60, value))
    first_fps = _finite_number(clips[0].get("fps"), 30.0)
    if first_fps <= 0:
        return 30
    return max(15, min(60, int(round(first_fps))))


def build_video_edit_command(
    tools: VideoClipTools,
    clips: Sequence[Mapping[str, Any]],
    output: str | Path,
    *,
    width: int,
    height: int,
    fps: int = 30,
    audio_clips: Sequence[Mapping[str, Any]] | None = None,
    codec: str = "h264",
) -> list[str]:
    if not tools.ffmpeg:
        raise VideoEditError("未检测到 ffmpeg，请安装 FFmpeg 或配置 SHIYIN_FFMPEG_PATH。")
    if not clips:
        raise VideoEditError("时间线上没有可导出的视频片段。")
    codec_key = str(codec or "h264").strip().lower()
    if codec_key not in _ALLOWED_CODECS:
        raise VideoEditError("导出编码仅支持 h264、prores_422、prores_422_hq 或 dnxhr_hq。")

    input_paths: list[str] = []
    path_to_index: dict[str, int] = {}
    for clip in clips:
        path = str(clip["source_path"])
        if path not in path_to_index:
            path_to_index[path] = len(input_paths)
            input_paths.append(path)
    for aclip in (audio_clips or []):
        path = str(aclip["source_path"])
        if path not in path_to_index:
            path_to_index[path] = len(input_paths)
            input_paths.append(path)

    command: list[str] = [
        tools.ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
    ]
    for path in input_paths:
        command.extend(["-i", path])

    filter_parts: list[str] = []
    concat_inputs: list[str] = []
    total_video_duration = 0.0
    for i, clip in enumerate(clips):
        src_idx = path_to_index[str(clip["source_path"])]
        in_pt = float(clip["in_point"])
        out_pt = float(clip["out_point"])
        speed = float(clip["speed"])
        volume = float(clip["volume"])
        muted = bool(clip["muted"])
        has_audio = bool(clip["has_audio"])
        out_dur = float(clip["output_duration"])
        total_video_duration += out_dur

        v_label = f"v{i}"
        a_label = f"a{i}"

        v_pts = (
            "(PTS-STARTPTS)"
            if abs(speed - 1.0) <= 1e-4
            else f"(PTS-STARTPTS)/{speed:.6f}"
        )
        v_chain = (
            f"[{src_idx}:v:0]"
            f"trim=start={in_pt:.6f}:end={out_pt:.6f},"
            f"setpts={v_pts},"
            f"scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,"
            f"setsar=1,"
            f"fps={fps},"
            f"format=yuv420p"
            f"[{v_label}]"
        )
        filter_parts.append(v_chain)

        if has_audio and not muted and volume > 1e-4:
            a_filters = [
                f"atrim=start={in_pt:.6f}:end={out_pt:.6f}",
                "asetpts=PTS-STARTPTS",
            ]
            tempo = _atempo_chain(speed)
            if tempo:
                a_filters.append(tempo)
            if abs(volume - 1.0) > 1e-4:
                a_filters.append(f"volume={volume:.4f}")
            a_filters.append("aresample=48000")
            a_filters.append("aformat=sample_fmts=fltp:channel_layouts=stereo")
            a_chain = f"[{src_idx}:a:0]" + ",".join(a_filters) + f"[{a_label}]"
        else:
            a_chain = (
                f"anullsrc=channel_layout=stereo:sample_rate=48000,"
                f"atrim=duration={out_dur:.6f},"
                f"asetpts=PTS-STARTPTS,"
                f"aformat=sample_fmts=fltp:channel_layouts=stereo"
                f"[{a_label}]"
            )
        filter_parts.append(a_chain)
        concat_inputs.append(f"[{v_label}][{a_label}]")

    if len(clips) == 1:
        filter_parts.append("[v0]null[vout]")
        filter_parts.append("[a0]anull[vaudio]")
    else:
        filter_parts.append(
            "".join(concat_inputs) + f"concat=n={len(clips)}:v=1:a=1[vout][vaudio]"
        )

    extra_audio_labels: list[str] = []
    for j, aclip in enumerate(audio_clips or []):
        src_idx = path_to_index[str(aclip["source_path"])]
        in_pt = float(aclip["in_point"])
        out_pt = float(aclip["out_point"])
        speed = float(aclip["speed"])
        volume = float(aclip["volume"])
        delay_ms = max(0, int(round(float(aclip["start_time"]) * 1000.0)))
        ea_label = f"ea{j}"
        a_filters = [
            f"atrim=start={in_pt:.6f}:end={out_pt:.6f}",
            "asetpts=PTS-STARTPTS",
        ]
        tempo = _atempo_chain(speed)
        if tempo:
            a_filters.append(tempo)
        if abs(volume - 1.0) > 1e-4:
            a_filters.append(f"volume={volume:.4f}")
        a_filters.append("aresample=48000")
        a_filters.append("aformat=sample_fmts=fltp:channel_layouts=stereo")
        if delay_ms > 0:
            a_filters.append(f"adelay={delay_ms}|{delay_ms}")
        filter_parts.append(f"[{src_idx}:a:0]" + ",".join(a_filters) + f"[{ea_label}]")
        extra_audio_labels.append(f"[{ea_label}]")

    if extra_audio_labels:
        mix_inputs = "[vaudio]" + "".join(extra_audio_labels)
        count = 1 + len(extra_audio_labels)
        filter_parts.append(
            f"{mix_inputs}amix=inputs={count}:duration=longest:dropout_transition=0:normalize=0,"
            f"atrim=duration={total_video_duration:.6f},asetpts=PTS-STARTPTS[aout]"
        )
    else:
        filter_parts.append("[vaudio]anull[aout]")

    command.extend(
        [
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            "[vout]",
            "-map",
            "[aout]",
        ]
    )

    if codec_key == "prores_422":
        command.extend([
            "-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le",
            "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2",
        ])
    elif codec_key == "prores_422_hq":
        command.extend([
            "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le",
            "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2",
        ])
    elif codec_key == "dnxhr_hq":
        command.extend([
            "-c:v", "dnxhd", "-profile:v", "dnxhr_hq", "-pix_fmt", "yuv422p",
            "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2",
        ])
    else:
        command.extend([
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
            "-movflags", "+faststart",
        ])

    command.extend(["-avoid_negative_ts", "make_zero", str(output)])
    return command


def render_video_edit(
    clips: Sequence[Mapping[str, Any]],
    media_generated_root: str | Path,
    canvas_id: str,
    *,
    audio_clips: Sequence[Mapping[str, Any]] | None = None,
    resolution: str = "auto",
    fps: float | int | None = 30,
    codec: str = "h264",
    tools: VideoClipTools | None = None,
    runner: Callable[..., Any] = subprocess.run,
    edit_id: str = "",
) -> dict[str, Any]:
    if not clips:
        raise VideoEditError("请至少添加一个视频片段到时间线。")
    resolved = tools or resolve_video_clip_tools()
    if not resolved.ready:
        raise VideoEditError("未检测到 FFmpeg/FFprobe，无法渲染剪辑视频。")

    codec_key = str(codec or "h264").strip().lower()
    if codec_key not in _ALLOWED_CODECS:
        raise VideoEditError("导出编码仅支持 h264、prores_422、prores_422_hq 或 dnxhr_hq。")

    probes_by_path: dict[str, dict[str, Any]] = {}
    for clip in clips:
        source_path = str(clip.get("source_path") or "").strip()
        if not source_path:
            raise VideoEditError("视频片段缺少源文件路径。")
        if source_path not in probes_by_path:
            probes_by_path[source_path] = probe_media(source_path, resolved, runner=runner)
    for aclip in (audio_clips or []):
        source_path = str(aclip.get("source_path") or "").strip()
        if source_path and source_path not in probes_by_path:
            probes_by_path[source_path] = probe_media(source_path, resolved, runner=runner)

    normalized = normalize_timeline_clips(clips, probes_by_path)
    normalized_audio = normalize_audio_clips(audio_clips, probes_by_path)
    width, height = resolve_edit_dimensions(normalized, resolution)
    target_fps = resolve_edit_fps(normalized, fps)
    total_duration = sum(float(item["output_duration"]) for item in normalized)

    out_ext = ".mov" if codec_key in {"prores_422", "prores_422_hq", "dnxhr_hq"} else ".mp4"
    clean_edit_id = _safe_id(edit_id, "剪辑任务 ID") if edit_id else f"edit_{uuid.uuid4().hex}"
    directory = canvas_edit_directory(media_generated_root, canvas_id)
    directory.mkdir(parents=True, exist_ok=True)
    output = directory / f"{clean_edit_id}{out_ext}"
    partial = directory / f".{clean_edit_id}.{uuid.uuid4().hex}.partial{out_ext}"

    command = build_video_edit_command(
        resolved,
        normalized,
        partial,
        width=width,
        height=height,
        fps=target_fps,
        audio_clips=normalized_audio,
        codec=codec_key,
    )
    try:
        timeout = max(240.0, total_duration * 20.0 + (len(normalized) + len(normalized_audio)) * 15.0)
        result = runner(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=False,
            timeout=timeout,
            creationflags=_WINDOWS_CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if result.returncode != 0 or not partial.is_file() or partial.stat().st_size <= 0:
            raise VideoEditError((result.stderr or "视频拼接导出失败。").strip())
        os.replace(partial, output)
    finally:
        partial.unlink(missing_ok=True)

    output_meta = probe_media(output, resolved, runner=runner)
    return {
        "edit_id": clean_edit_id,
        "path": str(output),
        "duration": float(output_meta.get("duration") or total_duration),
        "width": int(output_meta.get("width") or width),
        "height": int(output_meta.get("height") or height),
        "fps": float(output_meta.get("fps") or target_fps),
        "resolution": str(resolution or "auto").lower(),
        "codec": codec_key,
        "clip_count": len(normalized),
        "audio_clip_count": len(normalized_audio),
        "size": output.stat().st_size,
    }
