"""为已安装后端增加提示词记录与图片元数据模块，保留其余业务模块。"""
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


def patch_pyz(data, sources, refresh=False):
    if data[:4] != b"PYZ\0" or data[4:8] != importlib.util.MAGIC_NUMBER:
        raise ValueError("Python 与冻结后端字节码不兼容")
    entries = dict(marshal.loads(data[struct.unpack("!i", data[8:12])[0]:]))
    name = "canvas_core.prompt_provenance"
    if name in entries and not refresh:
        raise ValueError("目标已包含提示词追溯模块，请选择更新前原件")
    output = io.BytesIO(data[:16]); output.seek(16)
    toc = []
    for key, (kind, position, length) in entries.items():
        chunk = data[position:position + length]
        if key == "main":
            old = marshal.loads(zlib.decompress(chunk))
            wrapper = "import marshal as _fp_m, zlib as _fp_z\n" + f"exec(_fp_m.loads(_fp_z.decompress({zlib.compress(marshal.dumps(old),9)!r})))\n" + "from canvas_core.prompt_provenance import register_prompt_provenance\nregister_prompt_provenance(app, globals())\n"
            chunk = zlib.compress(marshal.dumps(compile(wrapper,"main.py","exec",optimize=1)),6)
        if key in sources:
            compiled=compile(sources[key],key.replace(".","/")+".py","exec",optimize=1)
            if compiled!=marshal.loads(zlib.decompress(chunk)):chunk=zlib.compress(marshal.dumps(compiled),6)
        toc.append((key,(kind,output.tell(),len(chunk))));output.write(chunk)
    for key, source in sources.items():
        if key in entries:continue
        chunk=zlib.compress(marshal.dumps(compile(source,key.replace('.','/')+'.py','exec',optimize=1)),6)
        toc.append((key,(0,output.tell(),len(chunk))));output.write(chunk)
    position=output.tell();output.write(marshal.dumps(toc));output.seek(8);output.write(struct.pack("!i",position))
    return output.getvalue()


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("original",type=Path);parser.add_argument("output",type=Path);parser.add_argument('--refresh',action='store_true');args=parser.parse_args()
    if args.output.exists():raise FileExistsError(args.output)
    root=Path(__file__).resolve().parents[1]
    sources={name:(root/(name.replace('.','/')+'.py')).read_text(encoding='utf-8') for name in ('canvas_core.fullscreen_preview','canvas_core.prompt_provenance','canvas_core.image_generation_metadata')}
    archive=CArchiveReader(str(args.original));original=args.original.read_bytes()
    # 保留整个旧包作为字节级前缀。运行中的 PyInstaller 旧进程会按原 PYZ
    # 绝对偏移延迟导入；重排旧包会让它在更新后的文件中读错位置。
    # 新进程读取末尾的新 TOC/PYZ，旧进程的原始偏移仍能读取原数据。
    payload=io.BytesIO(original[archive._start_offset:]);payload.seek(0,2);toc=[]
    for name,(position,compressed_length,length,compressed,kind) in archive.toc.items():
        if name=="PYZ.pyz":
            body=patch_pyz(archive.extract(name),sources,args.refresh);length=len(body)
            if compressed:body=zlib.compress(body,9)
            toc.append((payload.tell(),len(body),length,compressed,kind,name));payload.write(body)
        else:toc.append((position,compressed_length,length,compressed,kind,name))
    for option in archive.options:toc.append((payload.tell(),0,0,0,"o",option))
    offset=payload.tell();serialized=CArchiveWriter._serialize_toc(toc);payload.write(serialized)
    magic,_,_,_,version,library=struct.unpack(CArchiveWriter._COOKIE_FORMAT,original[-CArchiveWriter._COOKIE_LENGTH:])
    payload.write(struct.pack(CArchiveWriter._COOKIE_FORMAT,magic,payload.tell()+CArchiveWriter._COOKIE_LENGTH,offset,len(serialized),version,library))
    args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_bytes(original[:archive._start_offset]+payload.getvalue())
    assert args.output.read_bytes()[:len(original)]==original
    after=CArchiveReader(str(args.output));before_pyz=archive.open_embedded_archive("PYZ.pyz");after_pyz=after.open_embedded_archive("PYZ.pyz")
    changed={key for key in before_pyz.toc if before_pyz.extract(key,raw=True)!=after_pyz.extract(key,raw=True)}
    added=set(after_pyz.toc)-set(before_pyz.toc)
    expected_changed={'main'}|{key for key in sources if key in before_pyz.toc and before_pyz.extract(key)!=compile(sources[key],key.replace('.','/')+'.py','exec',optimize=1)}
    assert changed==expected_changed and added==set(sources)-set(before_pyz.toc)
    assert all(archive.extract(key)==after.extract(key) for key in archive.toc if key!="PYZ.pyz")
    report={"changed_modules":sorted(changed),"added_modules":sorted(added),"original_sha256":hashlib.sha256(original).hexdigest(),"sha256":hashlib.sha256(args.output.read_bytes()).hexdigest(),"other_archive_members_unchanged":True,"running_process_archive_offsets_preserved":True}
    args.output.with_suffix('.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report))


if __name__=="__main__":main()
