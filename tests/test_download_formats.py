"""下载格式跨普通下载、静默保存和批量入口保持一致。"""
import asyncio
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import UploadFile
from PIL import Image
from starlette.requests import Request

import main
from canvas_core.quick_save import download_filename, response_source_name


@pytest.mark.parametrize("source,mime,expected", [
    ("source.png", "", ".png"), ("source.mp4", "", ".mp4"),
    ("source.mov", "", ".mov"), ("source.wav", "", ".wav"),
    ("source.zip", "application/octet-stream", ".zip"),
    ("resource", "image/jpeg", ".jpg"), ("resource", "video/mp4", ".mp4"),
    ("resource", "audio/mpeg", ".mp3"), ("resource", "audio/mp4", ".m4a"),
    ("resource", "application/pdf", ".pdf"),
])
def test_download_names_follow_source_format(source, mime, expected):
    assert download_filename("作品", source, mime) == "作品" + expected
    assert download_filename("作品.wrong", source, mime) == "作品" + expected


def test_remote_rfc2231_filename_preserves_format_with_generic_mime():
    source = response_source_name("attachment; filename*=UTF-8''%E4%BD%9C%E5%93%81.zip", "resource")
    assert source == "作品.zip"
    assert download_filename("download", source, "application/octet-stream") == "download.zip"


@pytest.mark.parametrize("format,source_extension,extension", [("PNG", ".jpg", ".png"), ("JPEG", ".png", ".jpg"), ("WEBP", ".png", ".webp")])
def test_local_download_and_silent_save_use_actual_image_bytes(tmp_path, format, source_extension, extension):
    source = tmp_path / ("source" + source_extension)
    Image.new("RGB", (8, 8), "red").save(source, format=format)
    request = Request({"type": "http", "path": "/api/download-output", "headers": []})
    with patch.object(main, "output_file_from_url", return_value=str(source)):
        response = main.download_output(request, "/assets/output/source" + source_extension, name="作品")
        assert response.filename == "作品" + extension
        with patch.object(main, "quick_save_configured_directory", return_value=tmp_path / "downloads"):
            result = asyncio.run(main.quick_save_download(request, url="/assets/output/source" + source_extension, name="作品", file=None))
    assert result["name"] == response.filename
    assert Path(result["path"]).read_bytes() == source.read_bytes()


def test_uploaded_blob_format_overrides_wrong_name_and_mime(tmp_path):
    content = BytesIO()
    Image.new("RGB", (8, 8), "blue").save(content, format="WEBP")
    upload = UploadFile(filename="wrong.png", file=BytesIO(content.getvalue()))
    with patch.object(main, "quick_save_configured_directory", return_value=tmp_path):
        result = asyncio.run(main.quick_save_download(Request({"type": "http", "headers": []}), url="", name="作品.png", file=upload))
    assert result["name"] == "作品.webp"
    assert Path(result["path"]).read_bytes() == content.getvalue()


class Remote:
    status_code = 200

    def __init__(self, mime, disposition=""):
        self.headers = {"content-type": mime, "content-disposition": disposition}
        self.closed = False

    def raise_for_status(self):
        pass

    def close(self):
        self.closed = True

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def iter_content(self, chunk_size):
        yield b"original-file-content"


@pytest.mark.parametrize("mime,disposition,extension", [
    ("video/mp4", "", ".mp4"), ("audio/mpeg", "", ".mp3"),
    ("application/octet-stream", 'attachment; filename="bundle.zip"', ".zip"),
])
def test_remote_stream_and_silent_save_share_response_filename(tmp_path, mime, disposition, extension):
    remote = Remote(mime, disposition)
    request = Request({"type": "http", "path": "/api/download-output", "headers": []})
    with patch.object(main, "output_file_from_url", return_value=None), patch.object(main.requests, "get", return_value=remote):
        response = main.download_output(request, "https://example.test/resource", name="download")
        assert ("download" + extension) in response.headers["content-disposition"]

        async def consume():
            return b"".join([part async for part in response.body_iterator])

        assert asyncio.run(consume()) == b"original-file-content"
        assert remote.closed
        with patch.object(main, "quick_save_configured_directory", return_value=tmp_path), patch.object(main, "local_media_file_by_basename", return_value=None):
            result = asyncio.run(main.quick_save_download(request, url="https://example.test/resource", name="download", file=None))
    assert result["name"] == "download" + extension
    assert Path(result["path"]).read_bytes() == b"original-file-content"
