from __future__ import annotations

import hashlib
import re
import stat
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from threading import RLock

from PIL import Image, ImageOps, UnidentifiedImageError
from fastapi import HTTPException

from ..accounts import AccountIdentity
from ..media_integrity import atomic_write_bytes
from ..shared_media import clean_extension
from .config import PlatformConfig
from .store import PlatformStore


PREFIX = "/platform-media/"
MEDIA_NAME = re.compile(r"([0-9a-f]{64})\.([a-z0-9]{1,8})")
IMAGE_FORMATS = {"PNG", "JPEG", "WEBP", "GIF", "BMP", "TIFF", "AVIF"}
MIME_TYPES = {
    "png": "image/png", "jpg": "image/jpeg", "webp": "image/webp", "gif": "image/gif",
    "bmp": "image/bmp", "tiff": "image/tiff", "avif": "image/avif",
}


@dataclass(frozen=True)
class MediaBlob:
    sha: str
    ext: str
    width: int
    height: int
    size: int
    dhash: str

    @property
    def url(self) -> str:
        return f"{PREFIX}{self.sha}.{self.ext}"


class PlatformMedia:
    def __init__(self, store: PlatformStore, config: PlatformConfig) -> None:
        self.store = store
        self.config = config
        self.root = store.root / "media"
        self.previews = store.root.parent / "cache" / "platform-thumbnails"
        self._lock = RLock()

    @property
    def max_bytes(self) -> int:
        return self.config.upload_max_mb * 1024 * 1024

    def store_image(self, source, mime: str = "") -> MediaBlob:
        content_type = mime.split(";", 1)[0].strip().lower()
        if content_type and content_type != "application/octet-stream" and not content_type.startswith("image/"):
            raise HTTPException(415, "只支持上传图片")
        if content_type == "image/svg+xml":
            raise HTTPException(415, "不支持上传 SVG")
        data = source.read(self.max_bytes + 1)
        if not data:
            raise HTTPException(400, "图片文件为空")
        if len(data) > self.max_bytes:
            raise HTTPException(413, f"图片超过 {self.config.upload_max_mb} MB")
        try:
            with Image.open(BytesIO(data)) as image:
                if image.format not in IMAGE_FORMATS:
                    raise HTTPException(415, "图片格式不受支持")
                ext = clean_extension(image.format)
                width, height = image.size
                if width * height > 50_000_000:
                    raise HTTPException(413, "图片像素数超过上限")
                image.verify()
            with Image.open(BytesIO(data)) as image:
                raster = ImageOps.exif_transpose(image).convert("L").resize((9, 8), Image.Resampling.LANCZOS)
                pixels = tuple(raster.getdata())
        except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError) as exc:
            raise HTTPException(415, "图片内容无法解码") from exc
        dhash = 0
        for y in range(8):
            for x in range(8):
                i = y * 9 + x
                dhash = (dhash << 1) | (pixels[i] > pixels[i + 1])
        blob = MediaBlob(hashlib.sha256(data).hexdigest(), ext, width, height, len(data), f"{dhash:016x}")
        path = self.root / blob.sha[:2] / f"{blob.sha}.{blob.ext}"
        with self._lock:
            if not path.exists():
                atomic_write_bytes(str(path), data)
                path.chmod(stat.S_IREAD)
        return blob

    def add_reference(self, db, subject_id: str, blob: MediaBlob, account_id: str, visibility: str) -> None:
        db.execute(
            "INSERT INTO platform_media_refs(brand_id,subject_id,sha,ext,account_id,visibility) VALUES(?,?,?,?,?,?) "
            "ON CONFLICT(brand_id,subject_id,sha) DO UPDATE SET visibility=excluded.visibility,account_id=excluded.account_id",
            (self.config.brand_id, subject_id, blob.sha, blob.ext, account_id, visibility),
        )

    def resolve(self, value: str, *, account_id: str | None = None, admin: bool = False, public_only: bool = False) -> Path | None:
        name = value.removeprefix(PREFIX)
        match = MEDIA_NAME.fullmatch(name)
        if not match:
            return None
        sha, ext = match.groups()
        with self.store.read() as db:
            permitted = db.execute(
                "SELECT 1 FROM platform_media_refs WHERE brand_id=? AND sha=? AND ext=? AND "
                "(visibility='public' OR (NOT ? AND (? OR (visibility='private' AND account_id=?)))) LIMIT 1",
                (self.config.brand_id, sha, ext, public_only, admin, account_id),
            ).fetchone()
        if not permitted:
            return None
        path = self.root / sha[:2] / name
        return path if path.is_file() and path.resolve() == path else None

    def for_identity(self, value: str, identity: AccountIdentity) -> Path | None:
        return self.resolve(value, account_id=identity.account_id, admin=identity.is_admin)

    def thumbnail(self, path: Path, width: int) -> Path:
        if width <= 0:
            return path
        target = self.previews / f"{path.stem}-{width}.webp"
        if not target.is_file():
            with self._lock:
                if not target.is_file():
                    with Image.open(path) as image:
                        image = ImageOps.exif_transpose(image)
                        image.thumbnail((width, width), Image.Resampling.LANCZOS)
                        out = BytesIO()
                        image.save(out, "WEBP", quality=82)
                    atomic_write_bytes(str(target), out.getvalue())
        return target
