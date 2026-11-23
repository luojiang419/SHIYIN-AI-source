from __future__ import annotations

import json
import mimetypes
import tempfile
import zipfile
from collections import defaultdict
from contextlib import ExitStack
from pathlib import Path

from client import PlatformError


SUPPORTED={".png",".jpg",".jpeg",".webp",".gif",".bmp",".tif",".tiff",".avif"}
MAX_FILE=30*1024*1024
MAX_BATCH=140*1024*1024


def files_in(paths:list[str], recursive:bool):
    seen=set()
    for entry in paths:
        base=Path(entry).expanduser()
        if not base.exists():
            raise PlatformError(f"本机路径不存在：{base.name}")
        if base.is_symlink() or base.is_junction():
            continue
        if base.is_file():
            candidates=[base]
        else:
            candidates=base.rglob("*") if recursive else base.glob("*")
        for file in candidates:
            if not file.is_file() or file.is_symlink() or file.suffix.lower() not in SUPPORTED:
                continue
            resolved=file.resolve()
            root=base.resolve() if base.is_dir() else base.parent.resolve()
            if not resolved.is_relative_to(root) or resolved in seen:
                continue
            relative=resolved.relative_to(root)
            if any((root.joinpath(*relative.parts[:index])).is_junction()
                   for index in range(1,len(relative.parts))):
                continue
            seen.add(resolved)
            yield resolved,relative


def groups(files):
    current=[]
    size=0
    for file in files:
        length=file.stat().st_size
        if current and (len(current)==200 or size+length>MAX_BATCH):
            yield current
            current=[]
            size=0
        current.append(file)
        size+=length
    if current:
        yield current


def upload_assets(client,paths:list[str],category:str,tags:list[str],recursive:bool,
                  map_subfolders_to_categories:bool,dry_run:bool) -> dict:
    catalog=client.request("GET","/assets/categories")["data"]["items"]
    lookup={key:item["id"] for item in catalog for key in (item["name"],item["id"])}
    if category not in lookup:
        raise PlatformError("指定的公共素材分类不存在")
    targets=defaultdict(list)
    skipped=[]
    for file,relative in files_in(paths,recursive):
        if file.stat().st_size>MAX_FILE:
            skipped.append({"file":file.name,"reason":"超过单图 30 MB"})
            continue
        chosen=category
        if map_subfolders_to_categories and relative.parent.name:
            chosen=relative.parent.name
        if chosen not in lookup:
            skipped.append({"file":file.name,"reason":f"子文件夹分类不存在：{chosen}"})
            continue
        targets[lookup[chosen]].append(file)
    uploaded=[]
    failed=[]
    if dry_run:
        return {"dry_run":True,"count":sum(map(len,targets.values())),
                "groups":[{"category_id":key,"files":[file.name for file in values]} for key,values in targets.items()],
                "skipped":skipped}
    for identity,collection in targets.items():
        for batch in groups(collection):
            with ExitStack() as stack:
                parts=[("files",(file.name,stack.enter_context(file.open("rb")),
                                  mimetypes.guess_type(file.name)[0] or "application/octet-stream")) for file in batch]
                try:
                    response=client.request("POST","/assets/upload",files=parts,
                                            data={"category_id":identity,"tags":",".join(tags)})["data"]["items"]
                    for file,item in zip(batch,response):
                        if item.get("duplicate"):
                            skipped.append({"file":file.name,"reason":"已存在","id":item["id"]})
                        else:
                            uploaded.append({"file":file.name,"id":item["id"],"category_id":item["category_id"]})
                except PlatformError as exc:
                    failed.extend({"file":file.name,"reason":str(exc)} for file in batch)
    return {"uploaded":uploaded,"skipped":skipped,"failed":failed}


def preview_cases(client,csv_path:str,images_dir:str,mapping:dict):
    source=Path(csv_path).expanduser()
    if source.suffix.lower()!=".csv" or not source.is_file():
        raise PlatformError("需要本机 CSV 案例表格")
    with tempfile.TemporaryFile() as packaged:
        total=count=0
        with zipfile.ZipFile(packaged,"w",zipfile.ZIP_DEFLATED) as archive:
            for file,relative in files_in([images_dir],True):
                total+=file.stat().st_size
                count+=1
                if total>MAX_BATCH or count>1000:
                    raise PlatformError("图片目录本批超过限制，请分批导入")
                archive.write(file,relative.as_posix())
        packaged.seek(0)
        with source.open("rb") as csv_file:
            return client.request("POST","/viral/cases/import/preview",files=[
                ("csv_file",(source.name,csv_file,"text/csv")),("images",("images.zip",packaged,"application/zip")),
            ],data={"mapping":json.dumps(mapping,ensure_ascii=False)})
