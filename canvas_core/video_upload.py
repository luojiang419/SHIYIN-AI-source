"""Browser playback proxy for uploaded video; the source stays untouched for editing."""

import json
import os
import subprocess
import hashlib
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context, ContextVar
from pathlib import Path

from canvas_core.video_clip import resolve_video_clip_tools
from canvas_core.runtime import register_shutdown_callback


VIDEO_EXTENSIONS = {
    ".mp4", ".webm", ".mov", ".m4v", ".avi", ".mkv", ".flv",
    ".mxf", ".mts", ".m2ts", ".ts", ".mpg", ".mpeg", ".wmv", ".vob", ".3gp",
}

BROWSER_ASYNC_UPLOAD_ENABLED = True
BROWSER_PROXY_TIMEOUT_SECONDS = 3600
_JOB_LOCK = threading.RLock()
_PROCESSES = set()
_JOBS = {}
_POOL = None
_STOPPING = False
_CURRENT_CANCEL = ContextVar("video_transcode_cancel", default=None)


def start_browser_transcodes():
    global _STOPPING
    with _JOB_LOCK:
        _STOPPING = False


def stop_browser_transcodes():
    global _POOL, _STOPPING
    with _JOB_LOCK:
        _STOPPING = True
        running = list(_JOBS.values())
        processes = list(_PROCESSES)
        pool, _POOL = _POOL, None
        for future, cancelled in running:
            cancelled.set()
            future.cancel()
    for process in processes:
        try:
            if process.poll() is None:
                process.terminate()
        except OSError:
            pass
    deadline = time.monotonic() + 2
    for process in processes:
        try:
            process.wait(timeout=max(0.01, deadline-time.monotonic()))
        except subprocess.TimeoutExpired:
            process.kill()
        except OSError:
            pass
    if pool:
        pool.shutdown(wait=False, cancel_futures=True)


register_shutdown_callback(stop_browser_transcodes)


def _run_process(command, timeout):
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                               encoding="utf-8", errors="replace",
                               creationflags=0x08000000 if os.name == "nt" else 0)
    with _JOB_LOCK:
        _PROCESSES.add(process)
        cancelled = _CURRENT_CANCEL.get()
        if cancelled is not None and cancelled.is_set():
            try:
                process.terminate()
            except OSError:
                pass
    try:
        stdout, stderr = process.communicate(timeout=timeout)
        return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
    except subprocess.TimeoutExpired as exc:
        process.kill(); process.communicate()
        raise RuntimeError("生成视频播放版本超时") from exc
    finally:
        with _JOB_LOCK:
            _PROCESSES.discard(process)


def _job_path(store, identifier):
    if not re.fullmatch(r"[a-f0-9]{24}", str(identifier)):
        raise FileNotFoundError("播放任务不存在")
    return Path(store) / (identifier + ".json")


def _write_job(store, job):
    directory = Path(store)
    if not directory.is_dir():
        return
    destination = _job_path(store, job["id"])
    temporary = directory / f".{job['id']}.{uuid.uuid4().hex}.tmp"
    try:
        temporary.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
        os.replace(temporary, destination)
    finally:
        if temporary.exists():
            temporary.unlink()


def read_browser_playback_record(store, identifier):
    return json.loads(_job_path(store, identifier).read_text(encoding="utf-8"))


def _public_job(job):
    result = {key: job[key] for key in ("id", "status", "original_url", "created_at", "updated_at", "error", "preview_media_revision") if key in job}
    if job.get("status") == "ready" and job.get("has_proxy"):
        result["preview_url"] = job["preview_url"]
    return result


def _submit_job(store, job, on_ready=None, on_started=None):
    global _POOL
    key = (str(Path(store).resolve()), job["id"])
    with _JOB_LOCK:
        current = _JOBS.get(key)
        if current and not current[0].done():
            return
        # 在读到processing后转换可能已经完成；重新检查，不能重复编码旧快照。
        try:
            latest = read_browser_playback_record(store, job["id"])
            if latest.get("status") == "ready" and (not latest.get("has_proxy") or Path(latest["destination"]).is_file()):
                return
        except (OSError, ValueError, KeyError):
            pass
        if _STOPPING:
            return
        if _POOL is None:
            _POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="video-playback")
        cancelled = threading.Event()

        def work():
            value = dict(job)
            context_token = _CURRENT_CANCEL.set(cancelled)
            try:
                if cancelled.is_set():
                    return
                value.update(status="processing", updated_at=time.time(), error="")
                _write_job(store, value)
                if on_started:
                    try:on_started(_public_job(value))
                    except Exception:pass
                if cancelled.is_set():
                    return
                has_proxy = browser_playback_proxy(value["source"], value["destination"])
                value.update(status="ready", has_proxy=has_proxy, updated_at=time.time())
                if has_proxy:
                    stat = Path(value["destination"]).stat()
                    value["preview_media_revision"] = f"{stat.st_mtime_ns:x}-{stat.st_size:x}"
                _write_job(store, value)
                if on_ready and not cancelled.is_set():
                    try:on_ready(_public_job(value))
                    except Exception:pass  # 播放文件已成功，索引可在后续状态请求补齐。
            except Exception as exc:
                value.update(status="pending" if cancelled.is_set() else "failed",
                             error="" if cancelled.is_set() else str(exc)[-600:], updated_at=time.time())
                _write_job(store, value)
            finally:
                _CURRENT_CANCEL.reset(context_token)

        future = _POOL.submit(copy_context().run, work)
        _JOBS[key] = (future, cancelled)
        def finished(completed):
            with _JOB_LOCK:
                if _JOBS.get(key, (None,))[0] is completed:
                    _JOBS.pop(key, None)
        future.add_done_callback(finished)


def queue_browser_playback(source, destination, original_url, preview_url, store, on_ready=None, on_started=None):
    tools = resolve_video_clip_tools()
    suffix = Path(source).suffix.lower()
    if not tools.ffprobe:
        if suffix in {".mp4", ".m4v", ".webm"}:
            return None  # 保留无工具时原生容器的既有导入行为。
        raise RuntimeError("未检测到 FFprobe，无法为该视频准备播放版本")
    if not tools.ffmpeg and suffix not in {".mp4", ".m4v", ".webm"}:
        raise RuntimeError("未检测到 FFmpeg，无法为该视频准备播放版本")
    stat = Path(source).stat()
    identifier = hashlib.sha256(f"{os.path.normcase(os.path.abspath(source))}|{stat.st_mtime_ns}|{stat.st_size}".encode()).hexdigest()[:24]
    Path(store).mkdir(parents=True, exist_ok=True)
    try:
        job = read_browser_playback_record(store, identifier)
        if not isinstance(job,dict) or job.get("id")!=identifier or os.path.normcase(str(job.get("source") or ""))!=os.path.normcase(source) or os.path.normcase(str(job.get("destination") or ""))!=os.path.normcase(destination):
            raise ValueError("旧播放记录不匹配")
    except (OSError, ValueError):
        job = {"id": identifier, "source": source, "destination": destination,
               "original_url": original_url, "preview_url": preview_url,
               "status": "pending", "created_at": time.time(), "updated_at": time.time()}
    with _JOB_LOCK:
        running = _JOBS.get((str(Path(store).resolve()), identifier))
        if running and not running[0].done():
            return _public_job(job)
    if job.get("status") == "ready" and (not job.get("has_proxy") or Path(job["destination"]).is_file()):
        return _public_job(job)
    job.update(status="pending", error="")
    _write_job(store, job)
    _submit_job(store, job, on_ready, on_started)
    return _public_job(job)


def get_browser_playback_status(store, identifier, on_ready=None, on_started=None):
    job = read_browser_playback_record(store, identifier)
    if job.get("status") == "ready" and job.get("has_proxy") and not Path(job["destination"]).is_file():
        job.update(status="pending", error="")
    if job.get("status") in {"pending", "processing"}:
        _submit_job(store, job, on_ready, on_started)
    return _public_job(job)


def browser_playback_proxy(source: str, destination: str) -> bool:
    """Return whether a separate MP4 proxy was generated for this source."""
    tools = resolve_video_clip_tools()
    if not tools.ffprobe:
        if Path(source).suffix.lower() in {".mp4", ".m4v", ".webm"}:
            return False
        raise RuntimeError("未检测到 FFprobe，无法识别专业视频编码")
    probe = _run_process(
        [tools.ffprobe, "-v", "error", "-show_streams", "-of", "json", source],
        timeout=120,
    )
    if probe.returncode:
        raise ValueError("无法识别视频格式或文件已损坏")
    streams = json.loads(probe.stdout).get("streams") or []
    video = next((stream for stream in streams if stream.get("codec_type") == "video"), None)
    audio = next((stream for stream in streams if stream.get("codec_type") == "audio"), None)
    if not video:
        raise ValueError("文件不包含可解码的视频轨道")
    suffix = Path(source).suffix.lower()
    video_codec = video.get("codec_name")
    audio_codec = audio.get("codec_name") if audio else None
    pixel_format = video.get("pix_fmt")
    native_mp4 = suffix in {".mp4", ".m4v"} and video_codec == "h264" and pixel_format in {"yuv420p", "yuvj420p"} and audio_codec in {None, "aac", "mp3"}
    native_webm = suffix == ".webm" and video_codec in {"vp8", "vp9", "av1"} and pixel_format == "yuv420p" and audio_codec in {None, "opus", "vorbis"}
    if native_mp4 or native_webm:
        return False
    if not tools.ffmpeg:
        raise RuntimeError("未检测到 FFmpeg，无法为该视频生成浏览器播放版本")
    temporary = destination + ".tmp.mp4"
    command = [
        tools.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-threads", "2", "-i", source,
        "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast",
        "-crf", "23", "-pix_fmt", "yuv420p", "-threads", "2", "-c:a", "aac", "-b:a", "160k",
        "-movflags", "+faststart", temporary,
    ]
    try:
        result = _run_process(command, timeout=BROWSER_PROXY_TIMEOUT_SECONDS)
        if result.returncode or not os.path.getsize(temporary):
            raise RuntimeError((result.stderr or "视频转码失败")[-500:])
        os.replace(temporary, destination)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)
    return True
