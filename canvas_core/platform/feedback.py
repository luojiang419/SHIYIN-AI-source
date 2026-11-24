from __future__ import annotations

import json
import csv
import math
import uuid
from collections import defaultdict
from datetime import date
from io import StringIO

from fastapi import HTTPException
from pydantic import Field, ValidationError, model_validator

from ..accounts import now_ms
from .calibration import adjusted_weights, performance, platt, tune_parameters
from .jobs import PermanentJobError
from .media import PREFIX
from .scoring import CaseLabel, ScoringSpec
from .style_schema import Short, Structured
from .viral import AudienceProfile, CaseDraft, ConsumerProfile, LabelRule, SalesMetrics, VersionDraft


class FeedbackEntry(Structured):
    assessment_id: str = Field(min_length=1,max_length=80)
    sku: Short = ""
    category: str = Field(min_length=1,max_length=120)
    channel: str = Field(min_length=1,max_length=120)
    period_start: date
    period_end: date
    metrics: SalesMetrics
    audience: AudienceProfile = Field(default_factory=AudienceProfile)
    consumer: ConsumerProfile = Field(default_factory=ConsumerProfile)
    label: CaseLabel | None = None
    note: str = Field(default="",max_length=1000)

    @model_validator(mode="after")
    def validate_period(self):
        if self.period_end<self.period_start:
            raise ValueError("统计周期结束日期必须晚于或等于起始日期")
        return self


class FeedbackService:
    def __init__(self,runtime) -> None:
        self.runtime=runtime
        self.store=runtime.store
        self.brand=runtime.config.brand_id

    def submit(self,item:FeedbackEntry,actor:str) -> dict:
        assessment=self.runtime.assessments._load(item.assessment_id)
        if assessment["status"]!="succeeded":
            raise HTTPException(409,"请先完成该作品的潜力评估")
        work_id=assessment["work_id"] or assessment["media_sha"]
        timestamp=now_ms()
        with self.store.write() as db:
            identity=db.execute(
                "INSERT INTO launch_results(id,brand_id,account_id,work_id,media_sha,assessment_id,sku,channel,category,"
                "period_start,period_end,metrics_json,audience_json,consumer_json,label,label_source,note,created_by,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
                "ON CONFLICT(brand_id,account_id,work_id,channel,period_start,period_end) DO UPDATE SET "
                "assessment_id=excluded.assessment_id,sku=excluded.sku,category=excluded.category,"
                "metrics_json=excluded.metrics_json,audience_json=excluded.audience_json,consumer_json=excluded.consumer_json,"
                "label=excluded.label,label_source=excluded.label_source,note=excluded.note,status='pending',"
                "updated_at=excluded.updated_at RETURNING id",
                (uuid.uuid4().hex,self.brand,assessment["account_id"],work_id,assessment["media_sha"],item.assessment_id,
                 item.sku,item.channel,item.category,item.period_start.isoformat(),item.period_end.isoformat(),
                 item.metrics.model_dump_json(exclude_none=True),item.audience.model_dump_json(),item.consumer.model_dump_json(),
                 item.label or "normal","manual" if item.label else "rule",item.note,actor,timestamp,timestamp),
            ).fetchone()[0]
        job_id=self.runtime.jobs.enqueue("feedback_ingest",{"id":identity},f"account:{actor}",actor,
                                          dedupe_key=f"{identity}:{timestamp}")
        return {"id":identity,"job_id":job_id}

    def list(self,*,limit=100) -> list[dict]:
        with self.store.read() as db:
            rows=db.execute("SELECT * FROM launch_results WHERE brand_id=? ORDER BY updated_at DESC,id DESC LIMIT ?",
                            (self.brand,limit)).fetchall()
        return [open_entry(row) for row in rows]

    def get(self,identity:str) -> dict:
        with self.store.read() as db:
            row=db.execute("SELECT * FROM launch_results WHERE brand_id=? AND id=?",(self.brand,identity)).fetchone()
        if not row:
            raise HTTPException(404,"投放回填记录不存在")
        return open_entry(row)

    def remove(self,identity:str) -> None:
        item=self.get(identity)
        with self.store.write() as db:
            db.execute("DELETE FROM launch_results WHERE brand_id=? AND id=?",(self.brand,identity))
        if item["case_id"]:
            self.runtime.viral.remove_case(item["case_id"])

    def mark(self,account_id:str,work_id:str,actor:str,assessment_id:str|None=None):
        if assessment_id:
            report=self.runtime.assessments._load(assessment_id)
            if report["account_id"]!=account_id or (report["work_id"] or report["media_sha"])!=work_id:
                raise HTTPException(404,"找不到与作品匹配的评估")
        with self.store.write() as db:
            db.execute("INSERT INTO launched_works VALUES(?,?,?,?,?,?) ON CONFLICT(brand_id,account_id,work_id) "
                       "DO UPDATE SET assessment_id=excluded.assessment_id,marked_by=excluded.marked_by,marked_at=excluded.marked_at",
                       (self.brand,account_id,work_id,assessment_id,actor,now_ms()))

    def pending(self) -> list[dict]:
        with self.store.read() as db:
            rows=db.execute("SELECT l.* FROM launched_works l WHERE l.brand_id=? AND NOT EXISTS ("
                            "SELECT 1 FROM launch_results a WHERE a.brand_id=l.brand_id AND a.account_id=l.account_id "
                            "AND a.work_id=l.work_id) ORDER BY l.marked_at DESC LIMIT 200",(self.brand,)).fetchall()
        return [dict(row) for row in rows]

    def import_preview(self,content:bytes) -> dict:
        if len(content)>2_000_000:
            raise HTTPException(413,"回填表格不能超过 2 MB")
        try:
            try:
                text=content.decode("utf-8-sig")
            except UnicodeDecodeError:
                text=content.decode("gb18030")
        except UnicodeDecodeError as exc:
            raise HTTPException(400,"请提供 UTF-8 或 GBK 编码的 CSV") from exc
        reader=csv.DictReader(StringIO(text))
        staged=[]
        rows=[]
        with self.store.read() as db:
            for index,row in enumerate(reader,2):
                if index>501:
                    raise HTTPException(400,"每批最多预检 500 条投放数据")
                try:
                    target=(row.get("评估ID") or "").strip()
                    work=(row.get("作品ID") or "").strip()
                    sku=(row.get("SKU") or "").strip()
                    if not target and work:
                        found=db.execute("SELECT id FROM assessments WHERE brand_id=? AND work_id=? AND status='succeeded' "
                                         "ORDER BY created_at DESC LIMIT 1",(self.brand,work)).fetchone()
                        target=found[0] if found else ""
                    if not target and sku:
                        found=db.execute("SELECT assessment_id FROM launch_results WHERE brand_id=? AND sku=? "
                                         "ORDER BY updated_at DESC LIMIT 1",(self.brand,sku)).fetchone()
                        target=found[0] if found else ""
                    if not target or not db.execute("SELECT 1 FROM assessments WHERE brand_id=? AND id=? AND status='succeeded'",
                                                    (self.brand,target)).fetchone():
                        raise ValueError("找不到已完成的评估")
                    metrics={}
                    for label,key in {"销量":"sales","转化率":"conversion","曝光":"exposure","GMV":"gmv","ROI":"roi"}.items():
                        value=(row.get(label) or "").strip()
                        if value:
                            metrics[key]=float(value.removesuffix("%").replace(",",""))/(100 if value.endswith("%") else 1)
                    value=FeedbackEntry.model_validate({
                        "assessment_id":target,"sku":sku,"category":row.get("品类") or "","channel":row.get("渠道") or "",
                        "period_start":row.get("周期开始"),"period_end":row.get("周期结束"),
                        "metrics":metrics,"note":row.get("备注") or "",
                    })
                    staged.append({"line":index,"feedback":value.model_dump(mode="json")})
                    rows.append({"line":index,"status":"ready"})
                except (ValidationError,ValueError) as exc:
                    rows.append({"line":index,"status":"invalid","message":str(exc).splitlines()[0]})
        identity=uuid.uuid4().hex
        result={"id":identity,"rows":rows,"ready":len(staged),"invalid":len(rows)-len(staged)}
        with self.store.write() as db:
            db.execute("INSERT INTO feedback_imports(id,brand_id,report_json,created_at) VALUES(?,?,?,?)",
                       (identity,self.brand,json.dumps({**result,"staged":staged},ensure_ascii=False),now_ms()))
        return result

    def import_report(self,identity:str,*,staged=False) -> dict:
        with self.store.read() as db:
            row=db.execute("SELECT report_json,status FROM feedback_imports WHERE brand_id=? AND id=?",
                           (self.brand,identity)).fetchone()
        if not row:
            raise HTTPException(404,"回填导入记录不存在")
        result=json.loads(row["report_json"])
        if not staged:
            result.pop("staged",None)
        return {**result,"status":row["status"]}

    def import_job(self,ctx,payload:dict) -> dict:
        identity=payload["id"]
        current=self.import_report(identity,staged=True)
        if current["status"]=="committed":
            return {"import_id":identity,"ok":current["ok"]}
        prepared=current["staged"]
        if not prepared:
            raise PermanentJobError("没有可回填的有效记录")
        results={row["line"]:row for row in current["rows"]}
        imported=0
        for index,item in enumerate(prepared):
            ctx.progress(index/len(prepared),"正在提交回填记录")
            try:
                saved=self.submit(FeedbackEntry.model_validate(item["feedback"]),ctx.account_id or "admin")
                results[item["line"]].update(status="queued",feedback_id=saved["id"],job_id=saved["job_id"])
                imported+=1
            except HTTPException as exc:
                results[item["line"]].update(status="failed",message=exc.detail)
        with self.store.write() as db:
            db.execute("UPDATE feedback_imports SET status='committed',report_json=? WHERE brand_id=? AND id=?",
                       (json.dumps({"id":identity,"ok":imported,"rows":list(results.values())},ensure_ascii=False),self.brand,identity))
        return {"import_id":identity,"ok":imported}

    def ingest_job(self,ctx,payload) -> dict:
        item=self.get(payload["id"])
        report=self.runtime.assessments._load(item["assessment_id"])
        url=f"{PREFIX}{report['media_sha']}.{report['media_ext']}"
        media=self.runtime.media.resolve(url,admin=True)
        if media is None:
            raise PermanentJobError("无法读取评估作品副本")
        reference = json.loads(report["style_ref"] or "null") or {}
        group = self.runtime.styles.brand_for_reference(reference) or "default"
        description=CaseDraft(style_brand_id=group,title=f"投放作品 {item['sku'] or item['work_id'][:12]}",sku=item["sku"],
            category=item["category"],channel=item["channel"],period=f"{item['period_start']} 至 {item['period_end']}",
            metrics=item["metrics"],audience=item["audience"],consumer=item["consumer"],
            label=item["label"],label_source=item["label_source"],note=item["note"] or "")
        ctx.progress(.3,"正在同步投放案例")
        with media.open("rb") as handle:
            blob=self.runtime.media.store_image(handle)
        linked=self.runtime.viral.save_case(description,ctx.account_id or "admin",[blob],source="platform_work",
            identity=item["case_id"] or "",work_ref=f"{item['account_id']}:{item['work_id']}",import_key=None if item["case_id"] else f"feedback:{item['id']}")
        model=self.runtime.viral.model(report["model_id"],report["model_version"])
        if report["features_json"]:
            features=json.loads(report["features_json"])
            with self.store.write() as db:
                db.execute("UPDATE viral_cases SET features_json=?,feature_version=?,feature_tags=?,analysis_status='ready' WHERE id=?",
                           (report["features_json"],model["feature_version"],json.dumps(features["tags"],ensure_ascii=False),linked["id"]))
        self.runtime.viral.apply_rules(LabelRule(category=item["category"],channel=item["channel"]))
        updated=self.runtime.viral.case(linked["id"])
        with self.store.write() as db:
            changed=db.execute("UPDATE launch_results SET case_id=?,status='ready',label=? WHERE id=? AND updated_at=?",
                (linked["id"],updated["label"],item["id"],item["updated_at"])).rowcount
            if changed:
                db.execute("INSERT INTO notifications(brand_id,account_id,kind,title,body,link,created_at) "
                           "VALUES(?,?,?,?,?,?,?)",(self.brand,item["account_id"],"launch_feedback","作品投放结果",
                            "你的作品已获得投放数据","/static/works.html",now_ms()))
        self.queue_calibration_if_ready(ctx,model)
        return {"feedback_id":item["id"],"case_id":linked["id"],"label":updated["label"]}

    def queue_calibration_if_ready(self,ctx,model:dict) -> None:
        if model["status"]!="active":
            return
        rows=self.performance_rows(model["id"],model["version"])
        with self.store.read() as db:
            previous=db.execute(
                "SELECT max(json_extract(calibration_json,'$.sample_count')) FROM scoring_models "
                "WHERE brand_id=? AND id=? AND json_extract(calibration_json,'$.source_version')=?",
                (self.brand,model["id"],model["version"]),
            ).fetchone()[0] or 0
        if len(rows)-previous>=30 and len({row["hit"] for row in rows})>=2:
            identity=f"{model['id']}:{model['version']}"
            self.runtime.jobs.enqueue("feedback_calibrate",{"id":model["id"],"version":model["version"]},
                                      ctx.actor,ctx.account_id,dedupe_key=identity,priority=9)

    def to_style(self,identity:str,case_ids:list[str],actor:str) -> dict:
        reports=self.dna_reports(identity)
        if not reports:
            raise HTTPException(404,"品牌风格基因报告不存在")
        report=reports[0]
        positive=[item for item in report["result"] if item["direction"]=="positive"]
        eligible={case_id for item in positive for case_id in item["representatives"]}
        requested=list(dict.fromkeys(case_ids))
        if not 4<=len(requested)<=8 or any(key not in eligible for key in requested):
            raise HTTPException(400,"请选择 4 到 8 张正向特征代表图")
        blobs=[]
        for case_id in requested:
            image=self.runtime.viral.case(case_id)["media"][0]
            url=f"{PREFIX}{image['sha']}.{image['ext']}"
            path=self.runtime.media.resolve(url,admin=True)
            if not path:
                raise HTTPException(404,"无法读取品牌特征代表图")
            with path.open("rb") as handle:
                blobs.append(self.runtime.media.store_image(handle))
        prompt="品牌风格正向特征：\n"+"\n".join(f"{row['kind']} {row['value']}" for row in positive[:12])
        source=self.runtime.styles.create_source("品牌风格基因草稿",prompt,f"brand_dna:{identity}",blobs,actor,report["style_brand_id"])
        job_id=self.runtime.jobs.enqueue("style_analysis",{"source_id":source["id"]},f"account:{actor}",actor,
                                         dedupe_key=source["id"])
        return {"source_id":source["id"],"job_id":job_id}

    def performance_rows(self,model_id:str,version:int) -> list[dict]:
        with self.store.read() as db:
            rows=db.execute(
                "SELECT l.id,l.label,a.overall,a.grade,a.dimensions_json,a.llm_meta_json,v.sales_percentile "
                "FROM launch_results l JOIN assessments a ON l.assessment_id=a.id "
                "LEFT JOIN viral_cases v ON v.id=l.case_id WHERE l.brand_id=? AND l.status='ready' "
                "AND a.model_id=? AND a.model_version=? AND a.overall IS NOT NULL ORDER BY l.id",
                (self.brand,model_id,version),
            ).fetchall()
        return [{
            "id":row["id"],"score":row["overall"],"hit":row["label"]=="hit","grade":row["grade"],
            "dimensions":json.loads(row["dimensions_json"] or "{}"),"sales_percentile":row["sales_percentile"],
            **{key:value for key,value in json.loads(row["llm_meta_json"] or "{}").items()
               if key in {"rule_score","relative_position"}},
        } for row in rows]

    def performance(self,model_id:str,version:int) -> dict:
        model=self.runtime.viral.model(model_id,version)
        return {**performance(self.performance_rows(model_id,version)),"backtest":model["backtest"]}

    def calibrate_job(self,ctx,payload) -> dict:
        model=self.runtime.viral.model(payload["id"],payload.get("version"))
        spec=ScoringSpec.model_validate(model["config"])
        rows=self.performance_rows(model["id"],model["version"])
        if len(rows)<30 or len({row["hit"] for row in rows})<2:
            raise PermanentJobError("校准需要至少 30 条回填，且同时有爆款和非爆款")
        ctx.progress(.25,"正在拟合概率与权重")
        ids=[item.id for item in spec.dimensions]
        series=[[row["dimensions"].get(key,{}).get("score",50) for key in ids] for row in rows]
        labels=[row["hit"] for row in rows]
        settings=platt([row["score"] for row in rows],labels)
        weights=adjusted_weights(series,labels,[item.weight for item in spec.dimensions])
        alpha,beta,k=tune_parameters(rows,spec)
        new=spec.model_copy(update={"alpha":alpha,"beta":beta,"k":k,
            "dimensions":[dimension.model_copy(update={"weight":weight}) for dimension,weight in zip(spec.dimensions,weights)]})
        ctx.check_cancelled()
        draft=self.runtime.viral.create_model(VersionDraft(spec=new,note=f"基于 v{model['version']} 的 {len(rows)} 条回填数据校准"),ctx.account_id or "admin")
        with self.store.write() as db:
            db.execute("UPDATE scoring_models SET calibration_json=? WHERE brand_id=? AND id=? AND version=?",
                       (json.dumps({**settings,"source_version":model["version"],"sample_count":len(rows)}),
                        self.brand,draft["id"],draft["version"]))
        return {"model_id":draft["id"],"version":draft["version"],"status":"draft"}

    def dna_job(self,ctx,payload) -> dict:
        model=self.runtime.viral.model()
        brand = payload.get("style_brand_id", "default")
        self.runtime.styles.style_brand(brand)
        cases=[item for item in self.runtime.viral.training_cases(model["feature_version"],brand)
               if (not payload["category"] or item.category==payload["category"])
               and (not payload["channel"] or item.channel==payload["channel"])]
        results=dna(cases)
        identity=uuid.uuid4().hex
        with self.store.write() as db:
            db.execute("INSERT INTO brand_dna_reports VALUES(?,?,?,?,?,?,?,?,?,?)",
                       (identity,self.brand,payload["category"],payload["channel"],model["id"],model["version"],
                        json.dumps(results,ensure_ascii=False),ctx.actor,now_ms(),brand))
        return {"report_id":identity,"traits":len(results)}

    def dna_reports(self,identity:str|None=None) -> list[dict]:
        with self.store.read() as db:
            rows=db.execute("SELECT * FROM brand_dna_reports WHERE brand_id=? AND (? IS NULL OR id=?) "
                            "ORDER BY created_at DESC LIMIT 100",(self.brand,identity,identity)).fetchall()
        return [{**{key:row[key] for key in row.keys() if key!="result_json"},
                 "result":json.loads(row["result_json"])} for row in rows]


def open_entry(row) -> dict:
    item=dict(row)
    for key in ("metrics","audience","consumer"):
        item[key]=json.loads(item.pop(key+"_json"))
    return item


def dna(cases) -> list[dict]:
    hits=[case for case in cases if case.label=="hit"]
    lows=[case for case in cases if case.label in {"normal","poor"}]
    if len(hits)<8 or len(lows)<8:
        return []
    table=defaultdict(lambda:{"hit":[],"low":[]})
    for pool,rows in (("hit",hits),("low",lows)):
        for case in rows:
            features=case.features
            found={("色温",features.visual.color.temperature),("光线",features.visual.lighting),
                   ("构图",features.visual.composition),("背景",features.visual.background),
                   ("杂乱度",features.visual.clutter),*(("情绪",mood) for mood in features.emotion_story.mood)}
            for kind,value in found:
                if value and value!="未知":
                    table[(kind,value)][pool].append(case.id)
    result=[]
    for (kind,value),matching in table.items():
        hits_count,lows_count=len(matching["hit"]),len(matching["low"])
        count=hits_count+lows_count
        if count<8:
            continue
        hit_rate,low_rate=hits_count/len(hits),lows_count/len(lows)
        proportion=count/(len(hits)+len(lows))
        sd=math.sqrt(proportion*(1-proportion)*(1/len(hits)+1/len(lows)))
        p=math.erfc(abs(hit_rate-low_rate)/sd/math.sqrt(2)) if sd else 1
        if p<.05:
            result.append({"kind":kind,"value":value,"lift":hit_rate/low_rate if low_rate else None,
                           "direction":"positive" if hit_rate>low_rate else "negative","p_value":p,"samples":count,
                           "representatives":(matching["hit"] if hit_rate>low_rate else matching["low"])[:8]})
    return sorted(result,key=lambda row:row["p_value"])
