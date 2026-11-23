"""仅为安装冻结后端增加全屏设置/收藏模块，保留其余业务模块原样。"""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import io
import json
import marshal
from pathlib import Path
import struct
import zlib
from PyInstaller.archive.readers import CArchiveReader
from PyInstaller.archive.writers import CArchiveWriter


def patch_pyz(data, source):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("Python 与冻结后端字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    name = "canvas_core.fullscreen_preview"
    if name in entries:
        raise ValueError("目标已包含全屏查看模块，请选择更新前原件")
    output = io.BytesIO(data[:16]); output.seek(16)
    toc = []
    for key, (kind, position, length) in entries.items():
        chunk = data[position:position + length]
        if key == "main":
            old = marshal.loads(zlib.decompress(chunk))
            wrapper = "import marshal as _fp_m, zlib as _fp_z\n" + f"exec(_fp_m.loads(_fp_z.decompress({zlib.compress(marshal.dumps(old),9)!r})))\n" + "from canvas_core.fullscreen_preview import register_fullscreen_preview\nregister_fullscreen_preview(app, globals())\n"
            chunk = zlib.compress(marshal.dumps(compile(wrapper,"main.py","exec",optimize=1)),6)
        toc.append((key,(kind,output.tell(),len(chunk))));output.write(chunk)
    chunk = zlib.compress(marshal.dumps(compile(source,"canvas_core/fullscreen_preview.py","exec",optimize=1)),6)
    toc.append((name,(0,output.tell(),len(chunk))));output.write(chunk)
    position=output.tell();output.write(marshal.dumps(toc));output.seek(8);output.write(struct.pack("!i",position))
    return output.getvalue()


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("original",type=Path);parser.add_argument("output",type=Path);args=parser.parse_args()
    if args.output.exists():raise FileExistsError(args.output)
    source=(Path(__file__).resolve().parents[1]/"canvas_core/fullscreen_preview.py").read_text(encoding="utf-8")
    archive=CArchiveReader(str(args.original));original=args.original.read_bytes();payload=io.BytesIO();toc=[]
    for name,(_,_,_,compressed,kind) in archive.toc.items():
        body=archive.extract(name)
        if name=="PYZ.pyz":body=patch_pyz(body,source)
        length=len(body)
        if compressed:body=zlib.compress(body,9)
        toc.append((payload.tell(),len(body),length,compressed,kind,name));payload.write(body)
    for option in archive.options:toc.append((payload.tell(),0,0,0,"o",option))
    offset=payload.tell();serialized=CArchiveWriter._serialize_toc(toc);payload.write(serialized)
    magic,_,_,_,version,library=struct.unpack(CArchiveWriter._COOKIE_FORMAT,original[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT,magic,payload.tell()+CArchiveWriter._COOKIE_LENGTH,offset,len(serialized),version,library))
    args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_bytes(original[:archive._start_offset]+payload.getvalue())
    after=CArchiveReader(str(args.output));before_pyz=archive.open_embedded_archive("PYZ.pyz");after_pyz=after.open_embedded_archive("PYZ.pyz")
    changed={key for key in before_pyz.toc if before_pyz.extract(key,raw=True)!=after_pyz.extract(key,raw=True)}
    added=set(after_pyz.toc)-set(before_pyz.toc)
    assert changed=={"main"} and added=={"canvas_core.fullscreen_preview"}
    assert all(archive.extract(key)==after.extract(key) for key in archive.toc if key!="PYZ.pyz")
    print(json.dumps({"changed_modules":sorted(changed),"added_modules":sorted(added),"sha256":hashlib.sha256(args.output.read_bytes()).hexdigest(),"other_archive_members_unchanged":True}))


if __name__=="__main__":main()
