from __future__ import annotations

import asyncio
import hashlib
import json
import uuid
from datetime import date
from io import BytesIO
from pathlib import Path
from threading import RLock

from fastapi import HTTPException
from pydantic import Field, model_validator

from ..accounts import AccountIdentity, now_ms
from .calibration import probability
from .media import PREFIX
from .scoring import ScoringSpec, evaluate
from .style_schema import Structured
from .viral import COMPARISON
from .viral_schema import ComparativeReview, ViralFeatures


class AssessmentContext(Structured):
    category: str = Field(default="",max_length=120)
    channel: str = Field(default="",max_length=120)
    target_audience: str = Field(default="",max_length=500)


class AssessmentStart(Structured):
    work_id: str = Field(default="",max_length=200)
    media_url: str = Field(default="",max_length=4096)
    context: AssessmentContext = Field(default_factory=AssessmentContext)
    force: bool = False

    @model_validator(mode="after")
    def check_target(self):
        if not self.work_id and not self.media_url:
            raise ValueError("请指定待评估作品")
        return self


class AssessmentService:
    def __init__(self, runtime, resolve_work) -> None:
        self.runtime = runtime
        self.store = runtime.store
        self.brand = runtime.config.brand_id
        self.resolve_work = resolve_work
        self.submit_lock = RLock()

    def start(self, actor: AccountIdentity, payload: AssessmentStart, *, triggered="manual") -> dict:
        work, source = self.resolve_work(payload.work_id,payload.media_url)
        with Path(source).open("rb") as stream:
            data = stream.read(self.runtime.media.max_bytes+1)
        if len(data)>self.runtime.media.max_bytes:
            raise HTTPException(413,"作品图片超过平台大小限制")
        sha = hashlib.sha256(data).hexdigest()
        model = self.runtime.viral.model()
        context = payload.context.model_dump()
        key = hashlib.sha256(json.dumps([sha,model["id"],model["version"],context,work.get("id") or payload.work_id,work.get("style_ref")],sort_keys=True).encode()).hexdigest()
        with self.submit_lock:
            if not payload.force:
                with self.store.read() as db:
                    prior=db.execute(
                        "SELECT id,job_id,status FROM assessments WHERE brand_id=? AND account_id=? AND cache_key=? "
                        "AND status IN ('queued','running','succeeded') ORDER BY created_at DESC LIMIT 1",
                        (self.brand,actor.account_id,key),
                    ).fetchone()
                if prior:
                    return {"assessment_id":prior["id"],"job_id":prior["job_id"],"status":prior["status"],"cached":True}
            if triggered == "auto":
                today = date.today().isoformat()
                with self.store.read() as db:
                    used=db.execute("SELECT count(*) FROM assessments a JOIN usage_events u ON u.id=a.usage_id "
                                    "WHERE a.brand_id=? AND a.trigger='auto' AND u.day=? AND u.status IN ('pending','succeeded')",
                                    (self.brand,today)).fetchone()[0]
                if used>=self.runtime.config.auto_assessment_daily:
                    raise HTTPException(429,"今日自动评估预算已用完")
            usage_id = self.runtime.usage.reserve("assessment",model=model["id"],ref=key)
            identity = uuid.uuid4().hex
            try:
                blob=self.runtime.media.store_image(BytesIO(data))
                with self.store.write() as db:
                    db.execute(
                        "INSERT INTO assessments(brand_id,id,account_id,work_id,media_sha,media_ext,style_ref,"
                        "context_json,cache_key,usage_id,model_id,model_version,trigger,status,created_at) "
                        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?)",
                        (self.brand,identity,actor.account_id,work.get("id") or payload.work_id,blob.sha,blob.ext,
                         json.dumps(work.get("style_ref")),json.dumps(context,ensure_ascii=False),key,usage_id,
                         model["id"],model["version"],triggered,now_ms()),
                    )
                    self.runtime.media.add_reference(db,f"assessment:{identity}",blob,actor.account_id,"private")
                job_id=self.runtime.jobs.enqueue("assessment",{"assessment_id":identity,"force":payload.force},f"account:{actor.account_id}",
                                                 actor.account_id,dedupe_key=identity,priority=9 if triggered=="auto" else 5)
                with self.store.write() as db:
                    db.execute("UPDATE assessments SET job_id=? WHERE brand_id=? AND id=?",(job_id,self.brand,identity))
            except BaseException:
                self.runtime.usage.finish(usage_id,"failed")
                with self.store.write() as db:
                    db.execute("UPDATE assessments SET status='failed',error='评估提交失败' WHERE brand_id=? AND id=?",
                               (self.brand,identity))
                raise
        return {"assessment_id":identity,"job_id":job_id,"status":"queued","cached":False}

    def _load(self, identity: str):
        with self.store.read() as db:
            row=db.execute("SELECT * FROM assessments WHERE brand_id=? AND id=?",(self.brand,identity)).fetchone()
        if not row:
            raise HTTPException(404,"评估报告不存在")
        return row

    def report(self, identity: str, actor: AccountIdentity, *, admin=False) -> dict:
        row=self._load(identity)
        if row["account_id"]!=actor.account_id and not (admin and actor.is_admin):
            raise HTTPException(404,"评估报告不存在")
        return expose(row,admin and actor.is_admin)

    def list(self, actor: AccountIdentity, *, work_id="", account_id="", admin=False, limit=100) -> list[dict]:
        account=account_id if admin and actor.is_admin else actor.account_id
        with self.store.read() as db:
            rows=db.execute("SELECT * FROM assessments WHERE brand_id=? AND (?='' OR account_id=?) "
                            "AND (?='' OR work_id=?) ORDER BY created_at DESC,id DESC LIMIT ?",
                            (self.brand,account,account,work_id,work_id,limit)).fetchall()
        return [expose(row,admin and actor.is_admin) for row in rows]

    def work_grades(self, account_id: str, works: list[str]) -> dict:
        if not works:
            return {}
        with self.store.read() as db:
            rows=db.execute(
                "SELECT id,work_id,grade,overall FROM (SELECT id,work_id,grade,overall,row_number() "
                "OVER (PARTITION BY work_id ORDER BY created_at DESC,id DESC) AS rank FROM assessments "
                "WHERE brand_id=? AND account_id=? AND status='succeeded' AND work_id IN (SELECT value FROM json_each(?))) "
                "WHERE rank=1",
                (self.brand,account_id,json.dumps(works)),
            ).fetchall()
        return {row["work_id"]:{"id":row["id"],"grade":row["grade"],"score":row["overall"]} for row in rows}

    def agent_list(self,account_id:str,since:int,min_score:float,sort:str,limit:int) -> list[dict]:
        order={"-overall":"overall DESC,created_at DESC","overall":"overall,created_at DESC",
               "latest":"created_at DESC"}[sort]
        with self.store.read() as db:
            rows=db.execute(
                "SELECT * FROM assessments WHERE brand_id=? AND (?='' OR account_id=?) AND created_at>=? "
                f"AND status='succeeded' AND overall>=? ORDER BY {order},id DESC LIMIT ?",
                (self.brand,account_id,account_id,since,min_score,limit),
            ).fetchall()
        return [expose(row,True) for row in rows]

    def pending_usage(self) -> list[int]:
        with self.store.write() as db:
            db.execute("UPDATE assessments SET status='failed',error='评估任务未完成登记' "
                       "WHERE brand_id=? AND status='queued' AND job_id IS NULL",(self.brand,))
            return [row[0] for row in db.execute(
                "SELECT usage_id FROM assessments WHERE brand_id=? AND status IN ('queued','running') AND usage_id IS NOT NULL",
                (self.brand,),
            )]

    def on_job(self, job: dict) -> None:
        if job["kind"]!="assessment" or job["status"] not in {"cancelled","failed"}:
            return
        identity=json.loads(job["payload_json"])["assessment_id"]
        with self.store.write() as db:
            row=db.execute("UPDATE assessments SET status=?,error=?,finished_at=? WHERE brand_id=? AND id=? "
                           "AND status<>'succeeded' RETURNING usage_id",
                           (job["status"],job["error"],now_ms(),self.brand,identity)).fetchone()
        if row and row["usage_id"]:
            self.runtime.usage.finish(row["usage_id"],"failed")

    def run_job(self, ctx, payload: dict) -> dict:
        identity=payload["assessment_id"]
        row=self._load(identity)
        if row["status"]=="succeeded":
            return {"assessment_id":identity}
        if row["status"] in {"failed","cancelled"}:
            raise HTTPException(409,"评估已经结束")
        model=self.runtime.viral.model(row["model_id"],row["model_version"])
        context=json.loads(row["context_json"])
        image={"sha":row["media_sha"],"ext":row["media_ext"]}
        spec=ScoringSpec.model_validate(model["config"])
        with self.store.write() as db:
            db.execute("UPDATE assessments SET status='running' WHERE id=?",(identity,))
        ctx.progress(.1,"正在解析画面")
        force=bool(payload.get("force"))
        features=asyncio.run(self.runtime.viral.extract(model,[image],context,force=force))
        sample=ViralFeatures.model_validate(features["analysis"])
        brand = self.runtime.styles.brand_for_reference(json.loads(row["style_ref"] or "null"))
        cases = self.runtime.viral.training_cases(model["feature_version"],brand)
        comparison_scope = "同品牌" if brand else "全库"
        if brand and not (any(c.label == "hit" for c in cases) and any(c.label in ("normal","poor") for c in cases)):
            cases = self.runtime.viral.training_cases(model["feature_version"])
            comparison_scope = "同品牌正反样本不足，参考全库"
        base=evaluate(sample,cases,spec,category=context["category"],channel=context["channel"],exclude_sha=image["sha"])
        ctx.progress(.55,"正在对比案例")
        similar=base["nearest_hit"][:4]+base["nearest_low"][:2]
        review=None
        if similar:
            media=[image]+[self.runtime.viral.case(item["case_id"])["media"][0] for item in similar]
            review=asyncio.run(self.runtime.analysis.run(COMPARISON,ComparativeReview,media=media,
                user=json.dumps({"context":context,"comparison_refs":similar,
                                 "dimensions":[item.id for item in spec.dimensions]},ensure_ascii=False),force=force))
        correction=review["analysis"]["correction"] if review else 0
        suggestions=review["analysis"]["improvements"] if review else []
        result=evaluate(sample,cases,spec,category=context["category"],channel=context["channel"],
                        exclude_sha=image["sha"],correction=correction,calibrated=bool(model["calibration"]))
        ctx.progress(.9,"正在保存评估报告")
        ctx.check_cancelled()
        with self.store.write() as db:
            rows=db.execute("SELECT a.overall FROM assessments a WHERE a.brand_id=? AND a.model_id=? AND a.model_version=? "
                            "AND a.status='succeeded' AND json_extract(a.context_json,'$.category')=?",
                            (self.brand,row["model_id"],row["model_version"],context["category"])).fetchall()
            percentile=sum(item["overall"]<=result["score"] for item in rows)/len(rows) if rows else None
            calibrated=probability(result["score"],model["calibration"]) if model["calibration"] else None
            db.execute("UPDATE assessments SET status='succeeded',overall=?,grade=?,confidence=?,percentile=?,probability=?,dimensions_json=?,"
                       "features_json=?,similar_json=?,suggestions_json=?,llm_meta_json=?,finished_at=?,error=NULL WHERE id=?",
                       (result["score"],result["grade"],result["confidence"],percentile,calibrated,
                        json.dumps(result["dimensions"],ensure_ascii=False),json.dumps(features["analysis"],ensure_ascii=False),
                        json.dumps(result["nearest_hit"],ensure_ascii=False),json.dumps(suggestions,ensure_ascii=False),
                        json.dumps({"extract_model":features["model"],"compare_model":review["model"] if review else "",
                                    "comparison_scope":comparison_scope,"feature_version":model["feature_version"],"case_ids":[item["case_id"] for item in similar],
                                    "rule_score":result["rule_score"],"relative_position":result["relative_position"]},
                                   ensure_ascii=False),now_ms(),identity))
            db.execute("UPDATE usage_events SET status='succeeded' WHERE brand_id=? AND id=? AND status='pending'",
                       (self.brand,row["usage_id"]))
        return {"assessment_id":identity}


def expose(row, admin: bool) -> dict:
    fields=("id","work_id","status","overall","grade","probability","confidence","percentile","model_id","model_version",
            "trigger","created_at","finished_at","error")
    result={key:row[key] for key in fields}
    result.update(media_url=f"{PREFIX}{row['media_sha']}.{row['media_ext']}",notice="预评估，仅供参考，实际表现以投放数据为准")
    for key in ("dimensions","context","similar","suggestions"):
        result[key]=json.loads(row[key+"_json"]) if row[key+"_json"] else None
    result["comparison_scope"] = json.loads(row["llm_meta_json"] or "{}").get("comparison_scope", "")
    result["style_ref"]=json.loads(row["style_ref"]) if row["style_ref"] else None
    if admin:
        result["account_id"]=row["account_id"]
        result["llm_meta"]=json.loads(row["llm_meta_json"]) if row["llm_meta_json"] else None
        result["features"]=json.loads(row["features_json"]) if row["features_json"] else None
    return result
