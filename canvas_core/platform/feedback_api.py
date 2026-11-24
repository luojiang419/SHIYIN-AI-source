from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from starlette.concurrency import run_in_threadpool
from pydantic import Field

from .feedback import FeedbackEntry
from .style_schema import Structured


PREFIX="/api/admin/platform"


class MarkLaunched(Structured):
    assessment_id: str | None = Field(default=None,max_length=80)


class DNARequest(Structured):
    style_brand_id: str = Field(default='default', pattern=r'^(default|[a-f0-9]{32})$')
    category: str = Field(default="",max_length=120)
    channel: str = Field(default="",max_length=120)


class DraftFromDNA(Structured):
    case_ids: list[str] = Field(min_length=4,max_length=8)


def include_feedback_routes(router:APIRouter,deps,live_platform) -> None:
    def service(request:Request):
        deps.require_admin(request)
        return live_platform().feedback

    @router.get(PREFIX+"/feedback")
    def listing(request:Request,limit:Annotated[int,Query(ge=1,le=200)]=100):
        return {"items":service(request).list(limit=limit)}

    @router.post(PREFIX+"/feedback",status_code=202)
    def submit(payload:FeedbackEntry,request:Request):
        actor=deps.require_admin(request)
        return live_platform().feedback.submit(payload,actor.account_id)

    @router.get(PREFIX+"/feedback/pending")
    def pending(request:Request):
        return {"items":service(request).pending()}

    @router.post(PREFIX+"/feedback/import/preview",status_code=201)
    async def import_preview(request:Request,csv_file:Annotated[UploadFile,File()]):
        feedback=service(request)
        return await run_in_threadpool(feedback.import_preview,await csv_file.read(2_000_001))

    @router.post(PREFIX+"/feedback/import/{import_id}/commit",status_code=202)
    def import_commit(import_id:str,request:Request):
        actor=deps.require_admin(request)
        platform=live_platform()
        report=platform.feedback.import_report(import_id,staged=True)
        if report["status"]=="committed":
            return {"report":platform.feedback.import_report(import_id)}
        if not report["staged"]:
            raise HTTPException(400,"没有可回填的记录")
        job_id=platform.jobs.enqueue("feedback_import",{"id":import_id},f"account:{actor.account_id}",
                                     actor.account_id,dedupe_key=import_id)
        return {"job_id":job_id}

    @router.get(PREFIX+"/feedback/import/{import_id}")
    def import_report(import_id:str,request:Request):
        return service(request).import_report(import_id)

    @router.get(PREFIX+"/feedback/{feedback_id}")
    def detail(feedback_id:str,request:Request):
        return {"feedback":service(request).get(feedback_id)}

    @router.delete(PREFIX+"/feedback/{feedback_id}")
    def remove(feedback_id:str,request:Request):
        service(request).remove(feedback_id)
        return {"ok":True}

    @router.post(PREFIX+"/works/{account_id}/{work_id}/mark-launched")
    def mark_launched(account_id:str,work_id:str,payload:MarkLaunched,request:Request):
        actor=deps.require_admin(request)
        live_platform().feedback.mark(account_id,work_id,actor.account_id,payload.assessment_id)
        return {"ok":True}

    @router.get(PREFIX+"/viral/models/{model_id}/{version}/performance")
    def prediction_performance(model_id:str,version:int,request:Request):
        return service(request).performance(model_id,version)

    @router.post(PREFIX+"/viral/models/{model_id}/calibrate",status_code=202)
    def calibration(model_id:str,request:Request,version:int|None=None):
        actor=deps.require_admin(request)
        platform=live_platform()
        active=platform.viral.model(model_id,version) if version else platform.viral.model()
        if active["id"]!=model_id:
            raise HTTPException(404,"评分模型不存在")
        job=platform.jobs.enqueue("feedback_calibrate",{"id":model_id,"version":active["version"]},
                                  f"account:{actor.account_id}",actor.account_id,dedupe_key=f"{model_id}:{active['version']}")
        return {"job_id":job}

    @router.post(PREFIX+"/brand-dna/run",status_code=202)
    def run_dna(payload:DNARequest,request:Request):
        actor=deps.require_admin(request)
        platform=live_platform()
        job=platform.jobs.enqueue("brand_dna",payload.model_dump(),f"account:{actor.account_id}",
                                  actor.account_id,dedupe_key=f"{payload.category}:{payload.channel}")
        return {"job_id":job}

    @router.get(PREFIX+"/brand-dna/reports")
    def reports(request:Request):
        return {"items":service(request).dna_reports()}

    @router.get(PREFIX+"/brand-dna/reports/{report_id}")
    def report(report_id:str,request:Request):
        items=service(request).dna_reports(report_id)
        if not items:
            raise HTTPException(404,"品牌风格基因报告不存在")
        return {"report":items[0]}

    @router.post(PREFIX+"/brand-dna/reports/{report_id}/to-style",status_code=202)
    def to_style(report_id:str,payload:DraftFromDNA,request:Request):
        actor=deps.require_admin(request)
        return live_platform().feedback.to_style(report_id,payload.case_ids,actor.account_id)

    platform=deps.platform
    for key,handler in [("feedback_import",platform.feedback.import_job),("feedback_ingest",platform.feedback.ingest_job),
                        ("feedback_calibrate",platform.feedback.calibrate_job),("brand_dna",platform.feedback.dna_job)]:
        platform.jobs.register_handler(key,handler)
