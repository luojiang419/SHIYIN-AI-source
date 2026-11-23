"""上传响应不阻塞事件循环，并在独立线程池预生成槽位/画布缩略图。"""
import asyncio
import os
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from PIL import Image

import main


class FakeUpload:
    def __init__(self, name, content, content_type):
        self.filename = name
        self.content_type = content_type
        self._content = content

    async def read(self, size=-1):
        content, self._content = self._content, b""
        return content


def jpeg_bytes(size=(2400, 1600)):
    output = BytesIO()
    Image.new("RGB", size, (200, 80, 40)).save(output, format="JPEG", quality=90)
    return output.getvalue()


class UploadPreviewPrewarmTests(unittest.TestCase):
    def test_image_upload_prewarms_slot_and_canvas_previews_from_one_decode(self):
        with tempfile.TemporaryDirectory() as directory:
            preview_dir = Path(directory) / "previews"
            def path_for(name, _kind):
                return str(Path(directory) / name)
            opened = []
            original_open = Image.open
            def counting_open(*args, **kwargs):
                opened.append(args[0])
                return original_open(*args, **kwargs)
            with patch.object(main, "output_path_for", side_effect=path_for), \
                 patch.object(main, "output_url_for", side_effect=lambda name, _kind: f"/assets/input/{name}"), \
                 patch.object(main, "register_internal_media_object"), \
                 patch.object(main, "MEDIA_PREVIEW_DIR", str(preview_dir)):
                result = asyncio.run(main.upload_ai_reference([FakeUpload("big.jpg", jpeg_bytes(), "image/jpeg")]))
                item = result["files"][0]
                stored = path_for(Path(item["url"]).name, "input")
                self.assertEqual((item["width"], item["height"]), (2400, 1600))
                self.assertIn("w=384", item["preview_url"])
                future = None
                with main.MEDIA_PREVIEW_INFLIGHT_LOCK:
                    keys = [os.path.abspath(main.media_preview_cache_paths(stored, width)[0]) for width in main.UPLOAD_IMAGE_PREVIEW_WIDTHS]
                    future = main.MEDIA_PREVIEW_INFLIGHT.get(keys[0])
                if future is not None:
                    future.result(timeout=30)
                with patch("PIL.Image.open", side_effect=counting_open):
                    async def request_both():
                        outputs = []
                        for width in main.UPLOAD_IMAGE_PREVIEW_WIDTHS:
                            webp, png = main.media_preview_cache_paths(stored, width)
                            outputs.append(await main.get_or_build_media_preview(stored, width, webp, png))
                        return outputs
                    outputs = asyncio.run(request_both())
                for (path, media_type), width in zip(outputs, main.UPLOAD_IMAGE_PREVIEW_WIDTHS):
                    self.assertEqual(media_type, "image/webp")
                    with Image.open(path) as preview:
                        self.assertEqual(max(preview.size), width)
                # 预热已生成两种宽度，页面请求不再重新解码原图。
                self.assertNotIn(stored, [str(value) for value in opened])

    def test_prewarm_failure_falls_back_to_normal_preview_build(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.jpg"
            source.write_bytes(jpeg_bytes((800, 600)))
            with patch.object(main, "MEDIA_PREVIEW_DIR", str(Path(directory) / "previews")), \
                 patch.object(main, "build_media_preview_set", side_effect=RuntimeError("预热失败")):
                future = main.prewarm_upload_media_previews(str(source), (512,))
                self.assertIsNotNone(future)
                with self.assertRaises(RuntimeError):
                    future.result(timeout=30)
                webp, png = main.media_preview_cache_paths(str(source), 512)
                path, media_type = asyncio.run(main.get_or_build_media_preview(str(source), 512, webp, png))
            self.assertTrue(os.path.exists(path))
            self.assertIn(media_type, {"image/webp", "image/png"})


if __name__ == "__main__":
    unittest.main()
