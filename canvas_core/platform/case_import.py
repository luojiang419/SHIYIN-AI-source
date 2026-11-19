from __future__ import annotations

import csv
import json
import uuid
import zipfile
from dataclasses import asdict
from io import StringIO
from pathlib import PurePosixPath

from fastapi import HTTPException
from pydantic import ValidationError

from ..accounts import now_ms
from .jobs import PermanentJobError
from .media import MediaBlob
from .viral import CaseDraft


COLUMNS = {
    "title":"标题","sku":"SKU","category":"品类","sub_category":"子品类","channel":"渠道","price_band":"价格带",
    "image_type":"图片类型","launched_at":"上新日期","period":"统计周期","image":"图片",
    "sales":"销量","conversion":"转化率","exposure":"曝光","click_rate":"点击率","favorite_rate":"收藏率",
    "add_to_cart_rate":"加购率","gmv":"GMV","return_rate":"退货率","roi":"ROI","label":"标签","note":"备注",
}
RATES = {"conversion","click_rate","favorite_rate","add_to_cart_rate","return_rate"}
COUNTS = {"sales","exposure","gmv","roi"}
LABELS = {"爆款":"hit","潜力":"potential","普通":"normal","滞销":"poor"}


def template_csv() -> str:
    stream=StringIO()
    csv.writer(stream).writerow(COLUMNS.values())
    return "\ufeff"+stream.getvalue()


def clean_path(name: str) -> str:
    path=PurePosixPath(name.replace("\\","/"))
    if path.is_absolute() or ".." in path.parts or ":" in name or not path.name:
        raise ValueError("图片文件名无效")
    return path.as_posix()


class CaseImporter:
    def __init__(self, runtime) -> None:
        self.runtime=runtime
        self.store=runtime.store
        self.brand=runtime.config.brand_id

    def preview(self, csv_file, zip_file, mapping: dict, name: str, actor: str) -> dict:
        if not isinstance(mapping,dict) or any(key not in COLUMNS or not isinstance(value,str) or len(value)>120
                                              for key,value in mapping.items()):
            raise HTTPException(400,"CSV 列映射不正确")
        columns={**COLUMNS,**mapping}
        data=csv_file.read(2_000_001)
        if len(data)>2_000_000:
            raise HTTPException(413,"CSV 不能超过 2 MB")
        try:
            try:
                text=data.decode("utf-8-sig")
            except UnicodeDecodeError:
                text=data.decode("gb18030")
            reader=csv.DictReader(StringIO(text))
            for required in ("title","category","channel","image"):
                if columns[required] not in (reader.fieldnames or []):
                    raise HTTPException(400,f"CSV 缺少列：{columns[required]}")
            rows=[]
            for row in reader:
                if len(rows)>=1000:
                    raise HTTPException(400,"每次最多预检 1000 条案例")
                rows.append(row)
        except (UnicodeDecodeError,csv.Error) as exc:
            raise HTTPException(400,"请上传 UTF-8 或 GBK 编码的 CSV") from exc
        dictionaries=self.runtime.viral.dicts()
        allowed={key:{entry["value"] for entry in dictionaries.get(key,[])} for key in ("category","channel")}
        batch_id=uuid.uuid4().hex
        prepared=[]
        messages=[]
        try:
            with zipfile.ZipFile(zip_file) as archive:
                entries=archive.infolist()
                if len(entries)>2000 or sum(item.file_size for item in entries)>220*1024*1024:
                    raise HTTPException(413,"图片压缩包解压内容超过批量限制")
                images={}
                for item in entries:
                    if item.is_dir():
                        continue
                    path=clean_path(item.filename)
                    if path in images:
                        raise HTTPException(400,"压缩包包含重复文件名")
                    images[path]=item
                for index,row in enumerate(rows,2):
                    try:
                        raw={field:(row.get(column) or "").strip() for field,column in columns.items()}
                        path=clean_path(raw.pop("image"))
                        if path not in images:
                            raise ValueError("压缩包缺少对应图片")
                        for key in ("category","channel"):
                            if raw[key] not in allowed[key]:
                                raise ValueError("品类或渠道不在字典中")
                        metrics={}
                        for key in RATES|COUNTS:
                            value=raw.pop(key)
                            if value:
                                metrics[key]=float(value.removesuffix("%").replace(",",""))/(100 if value.endswith("%") else 1)
                        if not raw["launched_at"]:
                            raw["launched_at"]=None
                        raw["label"]=LABELS.get(raw["label"],raw["label"] or "normal")
                        item=CaseDraft.model_validate({**raw,"metrics":metrics})
                        with archive.open(images[path]) as stream:
                            blob=self.runtime.media.store_image(stream)
                        prepared.append({"line":index,"case":item.model_dump(mode="json"),"media":asdict(blob)})
                        messages.append({"line":index,"status":"ready","title":item.title})
                    except (HTTPException,ValidationError,ValueError) as exc:
                        explain=exc.detail if isinstance(exc,HTTPException) else str(exc).splitlines()[0]
                        messages.append({"line":index,"status":"invalid","message":explain})
        except (ValueError,RuntimeError,zipfile.BadZipFile) as exc:
            raise HTTPException(400,"图片文件必须为有效 ZIP，且文件名不能越界或重复") from exc
        with self.store.write() as db:
            db.execute("INSERT INTO case_imports(id,brand_id,file_name,mapping_json,total,ok,failed,report_json,created_by,created_at) "
                       "VALUES(?,?,?,?,?,0,?,?,?,?)",
                       (batch_id,self.brand,name[:120],json.dumps(mapping,ensure_ascii=False),len(rows),len(rows)-len(prepared),
                        json.dumps({"status":"preview","rows":messages,"staged":prepared},ensure_ascii=False),actor,now_ms()))
            for item in prepared:
                self.runtime.media.add_reference(db,f"case-import:{batch_id}",MediaBlob(**item["media"]),actor,"admin")
        return {"id":batch_id,"total":len(rows),"ready":len(prepared),"invalid":len(rows)-len(prepared),"rows":messages}

    def report(self, batch_id: str, *, include_staged=False) -> dict:
        with self.store.read() as db:
            row=db.execute("SELECT * FROM case_imports WHERE brand_id=? AND id=?",(self.brand,batch_id)).fetchone()
        if not row:
            raise HTTPException(404,"找不到导入记录")
        data=dict(row)
        result=json.loads(data.pop("report_json"))
        if not include_staged:
            result.pop("staged",None)
        data.update(result)
        return data

    def commit_job(self, ctx, payload: dict) -> dict:
        identity=payload["id"]
        report=self.report(identity,include_staged=True)
        if report["status"]=="committed":
            return {"import_id":identity,"ok":report["ok"],"failed":report["failed"]}
        if not report["staged"]:
            raise PermanentJobError("没有可导入的有效案例")
        outcomes={item["line"]:item for item in report["rows"]}
        active=self.runtime.viral.model()
        imported=skipped=failed=0
        for index,row in enumerate(report["staged"]):
            ctx.progress(index/len(report["staged"]),"正在导入案例与创建解析任务")
            try:
                item=CaseDraft.model_validate(row["case"])
                case=self.runtime.viral.save_case(item,ctx.account_id or "admin",[MediaBlob(**row["media"])],
                                                  source="import",import_key=f"{identity}:{row['line']}")
                job=self.runtime.jobs.enqueue("viral_case_analysis",{"case_id":case["id"],"model_id":active["id"],
                    "model_version":active["version"]},ctx.actor,ctx.account_id,dedupe_key=case["id"])
                outcomes[row["line"]].update(status="imported",case_id=case["id"],job_id=job)
                imported+=1
            except HTTPException as exc:
                status="skipped" if exc.status_code==409 else "failed"
                outcomes[row["line"]].update(status=status,message=exc.detail)
                skipped+=status=="skipped"
                failed+=status=="failed"
        with self.store.write() as db:
            db.execute("UPDATE case_imports SET ok=?,failed=?,report_json=? WHERE brand_id=? AND id=?",
                       (imported,failed+report["failed"],json.dumps({"status":"committed",
                         "skipped":skipped,"rows":list(outcomes.values())},ensure_ascii=False),self.brand,identity))
        return {"import_id":identity,"ok":imported,"skipped":skipped,"failed":failed+report["failed"]}
