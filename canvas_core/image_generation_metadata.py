"""PNG/JPEG/WebP 生成信息封装：保留原压缩图像数据，不重新编码像素。"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import tempfile
import xml.etree.ElementTree as ET
import zlib

from PIL import Image, ImageOps

NAMESPACE = "https://shiyin.ai/ns/generation/1.0/"
KEY = b"shiyin_generation"
JPEG_KEY = b"SHIYIN_GENERATION\0"
XMP_KEY = b"http://ns.adobe.com/xap/1.0/\0"
MAX_METADATA = 2 * 1024 * 1024
MAX_FILE = 128 * 1024 * 1024
ET.register_namespace("shiyin", NAMESPACE)


def unpack(data):
    decoder = zlib.decompressobj()
    raw = decoder.decompress(data, MAX_METADATA + 1)
    if len(raw) > MAX_METADATA or decoder.unconsumed_tail or not decoder.eof:
        raise ValueError("图片生成元信息过大或不完整")
    value = json.loads(raw)
    if not isinstance(value, dict) or value.get("schema") != "shiyin.generation/1":
        raise ValueError("图片生成元信息格式无效")
    return value


def png_chunks(data):
    position = 8
    while position + 12 <= len(data):
        length = struct.unpack_from(">I", data, position)[0]
        end = position + 12 + length
        if end > len(data):
            raise ValueError("PNG 数据不完整")
        kind=data[position+4:position+8]
        yield kind, data[position+8:end-4], data[position:end]
        position = end
        if kind == b"IEND":
            break


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind+data) & 0xffffffff)


def jpeg_segments(data):
    position = 2
    while position < len(data):
        start = position
        if data[position] != 0xff:
            raise ValueError("JPEG 数据无效")
        while position < len(data) and data[position] == 0xff:
            position += 1
        marker = data[position]; position += 1
        if marker in (0xda, 0xd9):
            yield marker, b"", data[start:]
            return
        if marker == 0x01 or 0xd0 <= marker <= 0xd7:
            yield marker, b"", data[start:position]
            continue
        length = struct.unpack_from(">H", data, position)[0]
        if length < 2 or position+length > len(data):
            raise ValueError("JPEG 段不完整")
        yield marker, data[position+2:position+length], data[start:position+length]
        position += length


def xmp_packet(compressed, previous=b""):
    if previous and len(previous) <= MAX_METADATA * 2:
        root = ET.fromstring(previous)
    else:
        root = ET.fromstring('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>')
    for parent in list(root.iter()):
        for item in list(parent):
            if item.attrib.get("{"+NAMESPACE+"}owner") == 'SHIYIN AI':parent.remove(item)
            else:item.attrib.pop("{"+NAMESPACE+"}data", None)
    rdf = next((item for item in root.iter() if item.tag.endswith("}RDF")), root)
    node = ET.SubElement(rdf, "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}Description")
    node.set("{"+NAMESPACE+"}data", base64.b64encode(compressed).decode())
    node.set("{"+NAMESPACE+"}owner",'SHIYIN AI')
    value=unpack(compressed);run=value.get('run',{});request=run.get('image_request',{})
    ET.SubElement(node,'{http://purl.org/dc/elements/1.1/}description').text=str(run.get('prompt',''))[:16000]
    for key in ('model','provider_id','size','quality'):
        if request.get(key) is not None:node.set('{'+NAMESPACE+'}'+key,str(request[key]))
    return ET.tostring(root, encoding="utf-8")


def read_xmp(data):
    if len(data) > MAX_METADATA * 2:
        return None
    root = ET.fromstring(data)
    for item in root.iter():
        value = item.attrib.get("{"+NAMESPACE+"}data")
        if value:
            return unpack(base64.b64decode(value, validate=True))
    return None


def webp_chunks(data):
    end = min(len(data), struct.unpack_from("<I", data, 4)[0] + 8)
    position = 12
    while position+8 <= end:
        length = struct.unpack_from("<I", data, position+4)[0]
        stop = position+8+length
        if stop > end:
            raise ValueError("WebP 数据不完整")
        yield data[position:position+4], data[position+8:stop]
        position = stop + length % 2


def webp_chunk(kind, data):
    return kind + struct.pack("<I", len(data)) + data + (b"\0" if len(data) % 2 else b"")


def embed(path, snapshot):
    path = Path(path)
    raw = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    if len(raw) > MAX_METADATA:
        raise ValueError("图片元信息超过 2 MiB，完整记录仍保留在 SQLite")
    if path.stat().st_size > MAX_FILE:
        raise ValueError("图片过大，完整记录保留在 SQLite")
    data = path.read_bytes(); packed = zlib.compress(raw, 9)
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        chunks = list(png_chunks(data)); output = [data[:8]]
        if not any(kind == b"IEND" for kind, _, _ in chunks):
            raise ValueError("PNG 缺少结束标记")
        for kind, content, encoded in chunks:
            if kind == b"siYN" or kind in (b"iTXt", b"tEXt", b"zTXt") and content.split(b"\0", 1)[0] == KEY:
                continue
            if kind == b"IEND":
                # 超长记录用私有辅助块，避免触发 Pillow 的文本解压上限。
                output.append(png_chunk(b"iTXt", KEY+b"\0\x01\0\0\0"+packed) if len(raw) < 512*1024 else png_chunk(b"siYN", packed))
            output.append(encoded)
        updated = b"".join(output)
    elif data.startswith(b"\xff\xd8"):
        pieces = [packed[i:i+64000] for i in range(0,len(packed),64000)]
        additions = b"".join(b"\xff\xef"+struct.pack(">H",len(JPEG_KEY)+4+len(piece)+2)+JPEG_KEY+struct.pack(">HH",index,len(pieces))+piece for index,piece in enumerate(pieces))
        packet = xmp_packet(packed)
        if len(packet)+len(XMP_KEY) <= 65533:
            additions += b"\xff\xe1"+struct.pack(">H",len(packet)+len(XMP_KEY)+2)+XMP_KEY+packet
        output = [data[:2]];inserted=False
        for marker, content, encoded in jpeg_segments(data):
            if marker == 0xef and content.startswith(JPEG_KEY):
                continue
            if marker == 0xe1 and content.startswith(XMP_KEY) and NAMESPACE.encode() in content:
                continue
            if not inserted and marker not in (0xe0,0xe1,0xe2):output.append(additions);inserted=True
            output.append(encoded)
        updated = b"".join(output)
    elif data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        chunks = list(webp_chunks(data)); output = []
        if not any(kind == b"VP8X" for kind, _ in chunks):
            with Image.open(path) as image:
                width,height = image.size; flags = 0x04 | (0x10 if "A" in image.mode else 0)
            output.append(webp_chunk(b"VP8X",bytes([flags])+b"\0"*3+(width-1).to_bytes(3,"little")+(height-1).to_bytes(3,"little")))
        previous = next((body for kind,body in chunks if kind == b"XMP "),b"")
        for kind,body in chunks:
            if kind == b"XMP ":
                continue
            if kind == b"VP8X":
                body = bytes([body[0] | 0x04])+body[1:]
            output.append(webp_chunk(kind,body))
        output.append(webp_chunk(b"XMP ",xmp_packet(packed,previous)))
        body = b"WEBP"+b"".join(output);updated = b"RIFF"+struct.pack("<I",len(body))+body
    else:
        return False
    fd, temp = tempfile.mkstemp(prefix='.generation-',suffix=path.suffix,dir=path.parent)
    try:
        with os.fdopen(fd,"wb") as file:
            file.write(updated);file.flush();os.fsync(file.fileno())
        os.replace(temp,path)
    finally:
        if os.path.exists(temp):os.unlink(temp)
    return True


def read(path):
    path = Path(path)
    if path.stat().st_size > MAX_FILE:
        return None
    data = path.read_bytes()
    try:
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            for kind,content,_ in png_chunks(data):
                if kind == b"siYN":return unpack(content)
                if kind == b"iTXt" and content.startswith(KEY+b"\0"):
                    value=content[len(KEY)+1:];flag=value[0];body=value[2:].split(b"\0",2)[2]
                    return unpack(body) if flag else (json.loads(body) if len(body)<=MAX_METADATA else None)
        elif data.startswith(b"\xff\xd8"):
            parts={};total=0;xmp=None
            for marker,content,_ in jpeg_segments(data):
                if marker == 0xef and content.startswith(JPEG_KEY):
                    index,total=struct.unpack_from(">HH",content,len(JPEG_KEY));parts[index]=content[len(JPEG_KEY)+4:]
                elif marker == 0xe1 and content.startswith(XMP_KEY) and NAMESPACE.encode() in content:
                    xmp=read_xmp(content[len(XMP_KEY):])
            if total and total<=128 and len(parts)==total:return unpack(b"".join(parts[i] for i in range(total)))
            if xmp:return xmp
        elif data.startswith(b"RIFF") and data[8:12] == b"WEBP":
            for kind,body in webp_chunks(data):
                if kind == b"XMP ":
                    value=read_xmp(body)
                    if value:return value
    except (ValueError,KeyError,IndexError,RecursionError,struct.error,zlib.error,ET.ParseError):
        pass
    # 兼容既有 PNG parameters/文本描述和 JPEG EXIF UserComment。
    try:
        with Image.open(path) as image:
            text=next((image.info.get(key) for key in ('parameters','Description','description','comment','Comment') if image.info.get(key)),None)
            if not text:
                exif=image.getexif();text=exif.get(0x9286) or exif.get(0x010e)
                if not text:
                    try:text=exif.get_ifd(0x8769).get(0x9286)
                    except (KeyError,TypeError):pass
            if isinstance(text,bytes):
                text=text[8:].decode('utf-16-be',errors='replace') if text.startswith(b'UNICODE\0') else text.removeprefix(b'ASCII\0\0\0').decode('utf-8',errors='replace')
            if isinstance(text,str) and text.strip() and len(text.encode())<=MAX_METADATA:
                model=re.search(r'(?:^|[,\n])\s*Model:\s*([^,\n]+)',text)
                size=re.search(r'(?:^|[,\n])\s*Size:\s*(\d+\s*x\s*\d+)',text)
                return {'schema':'shiyin.generation/1','external':True,'run':{'nodeType':'generator','node':{'model':model.group(1).strip() if model else ''},'prompt':text.strip(),'refs':[],'image_request':{'model':model.group(1).strip() if model else '', 'size':size.group(1).replace(' ','') if size else ''}}}
    except (OSError,ValueError,Image.DecompressionBombError):
        pass
    return None


def hashes(path, pixels=True):
    digest=hashlib.sha256()
    with open(path,'rb') as file:
        for part in iter(lambda:file.read(1024*1024),b''):digest.update(part)
    pixel_hash=''
    if pixels:
        try:
            with Image.open(path) as image:
                if getattr(image,'n_frames',1)>1:return digest.hexdigest(),''
                if image.width*image.height > 64*1024*1024:return digest.hexdigest(),''
                image=ImageOps.exif_transpose(image).convert('RGBA')
                value=hashlib.sha256(struct.pack('>II',*image.size)+image.tobytes());pixel_hash=value.hexdigest()
        except (OSError,ValueError,Image.DecompressionBombError):pass
    return digest.hexdigest(),pixel_hash
