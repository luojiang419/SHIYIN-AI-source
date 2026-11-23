from copy import deepcopy
import json
import random
import string

import pytest
from PIL import Image, PngImagePlugin
from canvas_core import image_generation_metadata as metadata


def generation():
    return {'schema':'shiyin.generation/1','record_id':'record-123','run':{'prompt':'复古棚拍，保留服装侧面细节。','node':{'model':'fixture'},'image_request':{'model':'fixture','provider_id':'local','size':'64x48','quality':'high'},'refs':[]}}


def encoded_pixels(data,kind):
    if kind=='PNG':return b''.join(body for name,body,_ in metadata.png_chunks(data) if name==b'IDAT')
    if kind=='JPEG':return next(raw for marker,_,raw in metadata.jpeg_segments(data) if marker==0xda)
    return [(name,body) for name,body in metadata.webp_chunks(data) if name in (b'VP8 ',b'VP8L',b'ANMF',b'ALPH')]


@pytest.mark.parametrize('kind,extension',[('PNG','png'),('JPEG','jpg'),('WEBP','webp')])
def test_metadata_survives_rename_and_preserves_compressed_pixels(tmp_path,kind,extension):
    path=tmp_path/('result.'+extension)
    image=Image.new('RGB',(64,48),'#a85632');image.putpixel((3,4),(1,2,3));image.save(path,format=kind)
    before=path.read_bytes()
    with Image.open(path) as image:decoded=image.convert('RGBA').tobytes()
    value=generation();assert metadata.embed(path,value)
    after=path.read_bytes();assert encoded_pixels(before,kind)==encoded_pixels(after,kind)
    with Image.open(path) as image:assert image.convert('RGBA').tobytes()==decoded
    assert metadata.read(path)==value
    size=path.stat().st_size;metadata.embed(path,value);assert path.stat().st_size==size
    renamed=tmp_path/('renamed.'+extension);path.rename(renamed);assert metadata.read(renamed)==value


def test_long_jpeg_payload_uses_multiple_application_segments(tmp_path):
    path=tmp_path/'large.jpg';Image.new('RGB',(16,16),'blue').save(path)
    value=generation();rng=random.Random(9);value['run']['prompt']=''.join(rng.choices(string.ascii_letters+string.digits,k=180000))
    assert metadata.embed(path,value);assert metadata.read(path)==value
    assert sum(marker==0xef for marker,_,_ in metadata.jpeg_segments(path.read_bytes()))>1


def test_existing_png_parameters_and_exif_comments_are_read(tmp_path):
    text='红色长裙，暖色自然光。\nSteps: 20, Model: legacy-model, Size: 1024x1536'
    png=tmp_path/'legacy.png';info=PngImagePlugin.PngInfo();info.add_text('parameters',text)
    Image.new('RGB',(20,20)).save(png,pnginfo=info)
    value=metadata.read(png);assert value['run']['prompt']==text;assert value['run']['image_request']['size']=='1024x1536'
    jpg=tmp_path/'legacy.jpg';exif=Image.Exif();exif[0x9286]=b'UNICODE\0'+text.encode('utf-16-be')
    Image.new('RGB',(20,20)).save(jpg,exif=exif)
    assert metadata.read(jpg)['run']['prompt']==text


def test_corrupt_metadata_does_not_change_the_file(tmp_path):
    path=tmp_path/'bad.png';path.write_bytes(b'\x89PNG\r\n\x1a\ncorrupt')
    before=path.read_bytes();assert metadata.read(path) is None
    with pytest.raises(ValueError):metadata.embed(path,generation())
    assert path.read_bytes()==before


def test_unsupported_format_has_hash_fallback(tmp_path):
    path=tmp_path/'asset.bmp';Image.new('RGB',(20,20)).save(path)
    assert metadata.embed(path,generation()) is False
    assert all(metadata.hashes(path))


def test_webp_alpha_is_preserved(tmp_path):
    path=tmp_path/'alpha.webp';Image.new('RGBA',(12,16),(250,30,10,90)).save(path,format='WEBP',lossless=True)
    with Image.open(path) as image:before=image.convert('RGBA').tobytes()
    value=generation();assert metadata.embed(path,value)
    with Image.open(path) as image:assert image.convert('RGBA').tobytes()==before
    assert metadata.read(path)==value
