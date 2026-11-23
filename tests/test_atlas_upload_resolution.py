import io
from pathlib import Path

from fastapi import UploadFile
from PIL import Image

from canvas_core.atlas.edit_jobs import normalize_upload


def test_reference_upload_preserves_imported_pixel_dimensions(tmp_path: Path):
    source = io.BytesIO()
    Image.new("RGB", (3200, 2400), (47, 128, 209)).save(source, format="PNG")
    source.seek(0)

    target = tmp_path / "reference.png"
    dimensions = normalize_upload(UploadFile(file=source, filename="reference.png"), target)

    assert dimensions == (3200, 2400)
    with Image.open(target) as saved:
        assert saved.size == dimensions
        assert saved.getpixel((3199, 2399)) == (47, 128, 209)
