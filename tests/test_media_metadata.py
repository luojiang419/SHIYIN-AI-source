import asyncio
import os
import time

import pytest
from PIL import Image

import main


def test_metadata_returns_oriented_size_and_content_revision(monkeypatch, tmp_path):
    path = tmp_path / 'photo.jpg'
    exif = Image.Exif(); exif[274] = 6
    Image.new('RGB', (40, 20)).save(path, exif=exif)
    monkeypatch.setattr(main, 'output_file_from_url', lambda _url: str(path))
    first = asyncio.run(main.media_metadata('/assets/input/photo.jpg'))
    stat = path.stat()
    assert (first['width'], first['height']) == (20, 40)
    assert first['media_revision'] == f'{stat.st_mtime_ns:x}-{stat.st_size:x}'
    Image.new('RGB', (12, 18)).save(path)
    stat = path.stat(); os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    second = asyncio.run(main.media_metadata('/assets/input/photo.jpg'))
    assert (second['width'], second['height']) == (12, 18)
    assert second['media_revision'] != first['media_revision']


def test_metadata_io_runs_outside_event_loop(monkeypatch):
    def slow(_url):
        time.sleep(0.15)
        return {'width': 1, 'height': 1}
    monkeypatch.setattr(main, 'media_metadata_sync', slow)
    async def scenario():
        started = time.perf_counter()
        async def timer():
            await asyncio.sleep(0.01)
            return time.perf_counter() - started - 0.01
        _, latency = await asyncio.gather(main.media_metadata('/assets/input/photo.png'), timer())
        return latency
    assert asyncio.run(scenario()) < 0.05


def test_metadata_rejects_unresolved_paths(monkeypatch):
    monkeypatch.setattr(main, 'output_file_from_url', lambda _url: None)
    with pytest.raises(main.HTTPException) as error:
        asyncio.run(main.media_metadata('/assets/input/../../private'))
    assert error.value.status_code == 404
