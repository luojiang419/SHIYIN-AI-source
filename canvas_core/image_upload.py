from __future__ import annotations

from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError


EXIF_ORIENTATION_TAG = 274


PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def png_has_exif_chunk(content: bytes) -> bool:
    """只遍历 PNG 块头判断是否带 eXIf；Pillow 读取 PNG EXIF 会先完整解码像素。"""
    if not content.startswith(PNG_SIGNATURE):
        return True
    position = len(PNG_SIGNATURE)
    while position + 8 <= len(content):
        length = int.from_bytes(content[position:position + 4], "big")
        chunk_type = content[position + 4:position + 8]
        if chunk_type == b"eXIf":
            return True
        if chunk_type == b"IEND":
            return False
        position += 12 + length
    return False


def normalize_image_orientation(content: bytes) -> tuple[bytes, int, int, bool]:
    """Bake EXIF orientation into image pixels while leaving upright files byte-for-byte intact."""
    try:
        with Image.open(BytesIO(content)) as source:
            image_format = str(source.format or "").upper()
            # 正向图片只需文件头里的尺寸与方向，避免为 4000 万像素原图做一次完整解码。
            if image_format == "PNG" and not png_has_exif_chunk(content):
                return content, int(source.width), int(source.height), False
            orientation = int(source.getexif().get(EXIF_ORIENTATION_TAG, 1) or 1)
            if orientation not in range(2, 9):
                return content, int(source.width), int(source.height), False
            source.load()

            normalized = ImageOps.exif_transpose(source)
            if image_format == "JPEG" and normalized.mode not in ("RGB", "L", "CMYK"):
                normalized = normalized.convert("RGB")
            exif = normalized.getexif()
            exif[EXIF_ORIENTATION_TAG] = 1
            save_options = {}
            if source.info.get("icc_profile"):
                save_options["icc_profile"] = source.info["icc_profile"]
            if len(exif):
                save_options["exif"] = exif.tobytes()
            if image_format == "JPEG":
                save_options.update(quality=95, subsampling=0, optimize=True)
            elif image_format == "WEBP":
                save_options.update(quality=95, method=4)
            elif image_format == "PNG":
                save_options.update(compress_level=6)

            output = BytesIO()
            normalized.save(output, format=image_format, **save_options)
            return output.getvalue(), int(normalized.width), int(normalized.height), True
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError(f"无法读取图片：{exc}") from exc
