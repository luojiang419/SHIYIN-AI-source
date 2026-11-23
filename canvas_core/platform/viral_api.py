from __future__ import annotations

import json

from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile
from pydantic import Field, ValidationError
from starlette.concurrency import run_in_threadpool

from .assessment import AssessmentStart
from .case_import import template_csv
from .style_schema import Structured
from .viral import CaseDraft, DictChange, LabelRule, VersionDraft


ADMIN = "/api/admin/platform/viral"


class AnalyzeCases(Structured):
    ids: list[str] = Field(min_length=1,max_length=200)
    model_version: int | None = Field(default=None,ge=1)


class AssessmentBatch(Structured):
    items: list[AssessmentStart] = Field(min_length=1,max_length=20)


def include_viral_routes(router: APIRouter, deps, live_platform) -> None:
    runtime = deps.platform

    def database(request: Request):
        deps.require_admin(request)
        return live_platform().viral

    @router.get(ADMIN+"/dicts")
    def dictionaries(request: Request):
        return {"items":database(request).dicts()}

    @router.put(ADMIN+"/dicts")
    def update_dictionary(payload: DictChange, request: Request):
        database(request).save_dict(payload)
        return {"ok":True}

    @router.get("/api/platform/assessment-context/defaults")
    def assessment_defaults(request: Request):
        deps.identity(request)
        catalog = live_platform().viral.dicts()
        return {key:[item["value"] for item in catalog.get(key,[])] for key in ("category","channel")}

    @router.get(ADMIN+"/cases")
    def cases(request: Request, category: str="", channel: str="", label: str="", status: str="",
              source: str="", cursor: str="", limit: Annotated[int,Query(ge=1,le=100)]=60):
        return database(request).list_cases(category=category[:120],channel=channel[:120],label=label[:20],
                                             status=status[:24],source=source[:24],cursor=cursor[:80],limit=limit)

    @router.get(ADMIN+"/cases/{case_id}")
    def case(case_id: str, request: Request):
        return {"case":database(request).case(case_id)}

    @router.post(ADMIN+"/cases", status_code=201)
    async def create_case(request: Request, payload_json: Annotated[str,Form(max_length=20_000)],
                          files: Annotated[list[UploadFile],File()]):
        identity = deps.require_admin(request)
        viral = live_platform().viral
        if not 1<=len(files)<=8:
            raise HTTPException(400,"请上传 1 到 8 张案例图片")
        try:
            payload = CaseDraft.model_validate_json(payload_json)
        except ValidationError as exc:
            raise HTTPException(422,"案例字段不符合格式要求") from exc
        blobs = [await run_in_threadpool(viral.media.store_image,file.file,file.content_type or "") for file in files]
        saved = await run_in_threadpool(viral.save_case,payload,identity.account_id,blobs)
        return {"case":saved}

    @router.put(ADMIN+"/cases/{case_id}")
    def edit_case(case_id: str, payload: CaseDraft, request: Request):
        identity = deps.require_admin(request)
        saved = live_platform().viral.save_case(payload,identity.account_id,identity=case_id)
        return {"case":saved}

    @router.delete(ADMIN+"/cases/{case_id}")
    def delete_case(case_id: str, request: Request):
        database(request).remove_case(case_id)
        return {"ok":True}

    @router.post(ADMIN+"/cases/reanalyze",status_code=202)
    def analyze_cases(payload: AnalyzeCases, request: Request):
        identity = deps.require_admin(request)
        platform = live_platform()
        model = platform.viral.model("default",payload.model_version) if payload.model_version else platform.viral.model()
        for case_id in dict.fromkeys(payload.ids):
            platform.viral.case(case_id)
        jobs = []
        for case_id in dict.fromkeys(payload.ids):
            arguments = {"case_id":case_id,"model_version":model["version"],"model_id":model["id"]}
            jobs.append(platform.jobs.enqueue(
                "viral_case_analysis",arguments,f"account:{identity.account_id}",identity.account_id,
                dedupe_key=f"{case_id}:{model['id']}:{model['version']}",
            ))
        return {"job_ids":jobs}

    @router.post(ADMIN+"/case-rules")
    def apply_label_rules(payload: LabelRule, request: Request):
        return database(request).apply_rules(payload)

    @router.get(ADMIN+"/import-template")
    def import_template(request: Request):
        database(request)
        return Response(template_csv(), media_type="text/csv",
                        headers={"Content-Disposition":'attachment; filename="case-import.csv"'})

    @router.post(ADMIN+"/import/preview",status_code=201)
    async def preview_import(request: Request,csv_file: Annotated[UploadFile,File()],
                             images: Annotated[UploadFile,File()],mapping: Annotated[str,Form(max_length=8000)]="{}"):
        actor=deps.require_admin(request)
        service=live_platform().case_importer
        try:
            fields=json.loads(mapping)
        except ValueError as exc:
            raise HTTPException(400,"列映射应为 JSON 对象") from exc
        return await run_in_threadpool(service.preview,csv_file.file,images.file,fields,
                                       csv_file.filename or "cases.csv",actor.account_id)

    @router.post(ADMIN+"/import/{import_id}/commit",status_code=202)
    def commit_import(import_id: str,request: Request):
        actor=deps.require_admin(request)
        platform=live_platform()
        report=platform.case_importer.report(import_id,include_staged=True)
        if report["status"]=="committed":
            return {"report":platform.case_importer.report(import_id)}
        if not report["staged"]:
            raise HTTPException(400,"没有可导入的有效案例")
        job_id=platform.jobs.enqueue("viral_case_import",{"id":import_id},f"account:{actor.account_id}",
                                     actor.account_id,dedupe_key=import_id)
        return {"job_id":job_id}

    @router.get(ADMIN+"/import/{import_id}")
    def read_import(import_id: str,request: Request):
        deps.require_admin(request)
        return live_platform().case_importer.report(import_id)

    @router.get(ADMIN+"/models")
    def list_models(request: Request):
        return {"items":database(request).model_versions()}

    @router.post(ADMIN+"/models",status_code=201)
    def save_model(payload: VersionDraft, request: Request):
        identity = deps.require_admin(request)
        return {"model":live_platform().viral.create_model(payload,identity.account_id)}

    @router.get(ADMIN+"/models/{model_id}/{version}")
    def read_model(model_id: str, version: int, request: Request):
        return {"model":database(request).model(model_id,version)}

    @router.post(ADMIN+"/models/{model_id}/{version}/backtest",status_code=202)
    def start_backtest(model_id: str, version: int, request: Request):
        identity = deps.require_admin(request)
        platform = live_platform()
        platform.viral.model(model_id,version)
        job_id = platform.jobs.enqueue("viral_backtest",{"model_id":model_id,"model_version":version},
                                       f"account:{identity.account_id}",identity.account_id,
                                       dedupe_key=f"{model_id}:{version}")
        return {"job_id":job_id}

    @router.post(ADMIN+"/models/{model_id}/{version}/activate")
    def activate_model(model_id: str, version: int, request: Request):
        return {"model":database(request).activate(model_id,version)}

    @router.post("/api/platform/assessments",status_code=202)
    def assess(payload: AssessmentStart, request: Request):
        actor=deps.identity(request)
        return live_platform().assessments.start(actor,payload)

    @router.post("/api/platform/assessments/batch",status_code=202)
    def assessment_batch(payload: AssessmentBatch, request: Request):
        actor=deps.identity(request)
        service=live_platform().assessments
        result=[]
        for item in payload.items:
            try:
                result.append(service.start(actor,item))
            except HTTPException as exc:
                result.append({"work_id":item.work_id,"error":exc.detail,"status_code":exc.status_code})
        return {"items":result}

    @router.get("/api/platform/assessments")
    def assessment_list(request: Request, work_id: str="", limit: Annotated[int,Query(ge=1,le=100)]=50):
        actor=deps.identity(request)
        return {"items":live_platform().assessments.list(actor,work_id=work_id[:200],limit=limit)}

    @router.get("/api/platform/assessments/{assessment_id}")
    def assessment_report(assessment_id: str, request: Request):
        return {"report":live_platform().assessments.report(assessment_id,deps.identity(request))}

    @router.get(ADMIN+"/assessments")
    def admin_assessments(request: Request, account_id: str="", limit: Annotated[int,Query(ge=1,le=100)]=50):
        actor=deps.require_admin(request)
        return {"items":live_platform().assessments.list(actor,admin=True,account_id=account_id[:80],limit=limit)}

    @router.get(ADMIN+"/assessments/{assessment_id}")
    def admin_assessment(assessment_id: str, request: Request):
        actor=deps.require_admin(request)
        return {"report":live_platform().assessments.report(assessment_id,actor,admin=True)}

    runtime.jobs.register_handler("viral_case_analysis",runtime.viral.case_job)
    runtime.jobs.register_handler("viral_backtest",runtime.viral.backtest_job)
    runtime.jobs.register_handler("assessment",runtime.assessments.run_job)
    runtime.jobs.register_handler("viral_case_import",runtime.case_importer.commit_job)
