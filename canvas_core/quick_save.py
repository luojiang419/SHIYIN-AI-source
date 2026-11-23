from __future__ import annotations

import mimetypes
import os
import re
import tempfile
from email.message import Message
from pathlib import Path
from threading import RLock
from typing import BinaryIO, Callable


_FINALIZE_LOCK = RLock()


def response_source_name(disposition: str, fallback: str) -> str:
    header = Message()
    header["Content-Disposition"] = disposition
    return safe_download_name(header.get_filename() or fallback, fallback)


def download_filename(name: str, source_name: str = "", content_type: str = "", detected_extension: str = "") -> str:
    """只修正名称，不转换内容；内容检测、明确 MIME、源文件后缀依次优先。"""
    filename = safe_download_name(name or source_name)
    mime = str(content_type or "").split(";", 1)[0].strip().lower()
    extension = detected_extension
    if not extension and mime not in {"", "application/octet-stream", "binary/octet-stream"}:
        extension = {"image/jpeg": ".jpg", "audio/wav": ".wav", "audio/x-wav": ".wav",
                     "audio/mp4": ".m4a", "audio/mpeg": ".mp3", "video/mp4": ".mp4",
                     "video/quicktime": ".mov", "application/x-zip-compressed": ".zip"}.get(mime)
        extension = extension or mimetypes.guess_extension(mime, strict=False)
    extension = extension or Path(source_name).suffix
    if extension:
        extension = {".jpe": ".jpg", ".jpeg": ".jpg", ".jpg_x": ".jpg", ".jpeg_x": ".jpg"}.get(extension.lower(), extension.lower())
        filename = os.path.splitext(filename)[0] + extension
    return safe_download_name(filename)


def safe_download_name(name: str, fallback: str = "download.bin") -> str:
    filename = Path(str(name or "").strip()).name or fallback
    filename = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", filename).strip(" .")
    if not filename:
        filename = fallback
    stem, suffix = os.path.splitext(filename)
    if len(filename) > 220:
        filename = f"{stem[: max(1, 220 - len(suffix))]}{suffix}"
    return filename


def unique_destination(directory: str | Path, filename: str) -> Path:
    root = Path(directory).expanduser().resolve()
    safe_name = safe_download_name(filename)
    stem, suffix = os.path.splitext(safe_name)
    candidate = root / safe_name
    sequence = 2
    while candidate.exists():
        candidate = root / f"{stem} ({sequence}){suffix}"
        sequence += 1
    return candidate


def save_stream(
    directory: str | Path,
    filename: str | Callable[[], str],
    writer: Callable[[BinaryIO], None],
) -> Path:
    root = Path(directory).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    if not root.is_dir():
        raise ValueError("快捷保存路径不是文件夹")
    fd, temporary_name = tempfile.mkstemp(prefix=".shiyin-quick-save-", suffix=".part", dir=str(root))
    temporary = Path(temporary_name)
    try:
        with os.fdopen(fd, "wb") as target:
            writer(target)
            target.flush()
            os.fsync(target.fileno())
        with _FINALIZE_LOCK:
            destination = unique_destination(root, filename() if callable(filename) else filename)
            os.replace(temporary, destination)
        return destination
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        temporary.unlink(missing_ok=True)
        raise
