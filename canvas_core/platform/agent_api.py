from __future__ import annotations

import datetime
import json
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse
from pydantic import Field, ValidationError
from starlette.concurrency import run_in_threadpool

from ..account_storage import account_scope
from ..accounts import AccountIdentity
from .accounts_admin import QuotaSettings
from .agent_tokens import AgentPrincipal, CONTENT, READ_ONLY, SCOPES, TOKEN_PREFIX, TokenCreate
from .asset_api import CategoryChange, ReviewDecision, upload_public_files
from .assessment import AssessmentStart
from .feedback import FeedbackEntry
from .showcase import ShowcaseDraft
from .style_api import AnalysisRequest, PublishNote, TrialGenerate
from .style_schema import Structured
from .styles import StyleBrand, StyleDraft
from .styles import style_image_url
from .viral import CaseDraft


PREFIX="/api/agent/v1"
TOKEN_ADMIN="/api/admin/platform/agent/tokens"


class Confirmed(Structured):
    confirm: bool = False
    dry_run: bool = False


class AgentUserChange(Confirmed):
    disabled: bool | None = None
    display_name: str | None = Field(default=None,max_length=80)
    quota: QuotaSettings | None = None


class AgentAssetReview(ReviewDecision):
    confirm: bool = False
    dry_run: bool = False


class AgentAssessment(AssessmentStart):
    account_id: str = Field(min_length=1,max_length=64)


class AgentImportCommit(Confirmed):
    import_id: str = Field(min_length=1,max_length=80)


def result(data=None, *, job_id=None, warnings=None) -> dict:
    return {"ok":True,"data":data if data is not None else {},
            **({"job_id":job_id} if job_id else {}),**({"warnings":warnings} if warnings else {})}


def failure(status:int, detail, headers=None) -> JSONResponse:
    if isinstance(detail,dict):
        error={"code":detail.get("code","request_failed"),"message":detail.get("message","请求失败"),
               "hint":detail.get("hint","")}
    else:
        code={401:"unauthorized",403:"forbidden",404:"not_found",409:"conflict",422:"invalid_request",429:"rate_limited"}.get(status,"request_failed")
        error={"code":code,"message":str(detail),"hint":""}
    return JSONResponse({"ok":False,"error":error},status_code=status,headers=headers)


def confirmed(confirm:bool,warning:str) -> None:
    if not confirm:
        raise HTTPException(409,{"code":"confirmation_required","message":warning,
                                 "hint":"确认影响后传入 confirm=true"})


def day_start(value:str) -> int:
    if not value:
        return 0
    today=datetime.date.today()
    try:
        if value=="today":
            day=today
        elif value.endswith("d") and value[:-1].isdigit():
            day=today-datetime.timedelta(days=min(3650,max(0,int(value[:-1])-1)))
        else:
            day=datetime.date.fromisoformat(value)
        return int(datetime.datetime.combine(day,datetime.time.min).timestamp()*1000)
    except (OverflowError,OSError,ValueError) as exc:
        raise HTTPException(400,"时间参数应为 today、7d 或 ISO 日期") from exc


def include_agent_routes(router:APIRouter, deps, live_platform, settings_model) -> None:
    agent=APIRouter(prefix=PREFIX,tags=["platform-agent-v1"])
    runtime=deps.platform

    def ready(request:Request):
        if deps.runtime_mode!="server":
            raise HTTPException(404,"平台智能体接口只在服务端模式提供")
        return live_platform()

    def take(request:Request) -> AgentPrincipal:
        chosen=ready(request)
        peer=deps.client_connection.peer(request)
        if deps.client_connection.client_scheme(request)!="https" and not (
            deps.client_connection.is_local_request(request) and peer in {"127.0.0.1","::1","localhost"}
        ):
            raise HTTPException(401,"请通过 HTTPS 使用智能体访问令牌")
        return chosen.agent_tokens.authenticate(request,deps.client_connection.client_ip(request))

    def require_scope(*scopes:str):
        def dependency(identity:AgentPrincipal=Depends(take)):
            for scope in scopes:
                if scope not in identity.scopes:
                    raise HTTPException(403,{"code":"missing_scope","message":f"缺少权限 {scope}","hint":scope})
            return identity
        return Depends(dependency)

    def target(account_id:str) -> AccountIdentity:
        account=runtime.accounts.account_by_id(account_id)
        if not account or account["deleted_at"]:
            raise HTTPException(404,"账号不存在")
        return AccountIdentity.from_row(account)

    @router.get(TOKEN_ADMIN)
    def tokens(request:Request):
        actor=deps.require_admin(request)
        platform=ready(request)
        values=platform.agent_tokens.list(actor.account_id)
        requested={f"token:{item['id']}":item for item in values}
        for item in values:
            item["calls_7d"]=0
        if requested:
            with platform.store.read() as db:
                counts=db.execute(
                    "SELECT actor,count(*) AS calls FROM audit_events WHERE brand_id=? AND created_at>=? "
                    "AND actor IN (SELECT value FROM json_each(?)) GROUP BY actor",
                    (platform.config.brand_id,int(datetime.datetime.now().timestamp()*1000)-7*86_400_000,
                     json.dumps(list(requested))),
                ).fetchall()
            for count in counts:
                requested[count["actor"]]["calls_7d"]=count["calls"]
        return {"items":values,"scopes":sorted(SCOPES),
                "presets":{"read_only":sorted(READ_ONLY),"content":sorted(CONTENT),"all":sorted(SCOPES)}}

    @router.post(TOKEN_ADMIN,status_code=201)
    def create_token(value:TokenCreate,request:Request):
        actor=deps.require_admin(request)
        return JSONResponse(ready(request).agent_tokens.create(actor,value),status_code=201,headers={"Cache-Control":"no-store"})

    @router.delete(TOKEN_ADMIN+"/{token_id}")
    def revoke_token(token_id:str,request:Request):
        actor=deps.require_admin(request)
        ready(request).agent_tokens.revoke(token_id,actor.account_id)
        return {"ok":True}

    @agent.get("/whoami",summary="查询令牌权限")
    def whoami(actor:AgentPrincipal=Depends(take)):
        return result({"token_id":actor.id,"name":actor.name,"prefix":actor.prefix,"scopes":sorted(actor.scopes),
                       "expires_at":actor.expires_at,"platform_name":runtime.config.platform_name})

    @agent.get("/openapi.json",include_in_schema=False)
    def schema(actor:AgentPrincipal=Depends(take)):
        data=get_openapi(title="SHIYING 智能体接口",version="1.0",routes=agent.routes)
        data.setdefault("components",{}).setdefault("securitySchemes",{})["PersonalAccessToken"]={
            "type":"http","scheme":"bearer","bearerFormat":"shy_pat",
        }
        data["security"]=[{"PersonalAccessToken":[]}]
        return data

    @agent.get("/overview",summary="读取平台概览")
    def overview(actor:AgentPrincipal=require_scope("usage:read")):
        return result(runtime.overview())

    @agent.get("/jobs",summary="按状态查询后台任务")
    def jobs(status:str|None=None,kind:str|None=None,limit:Annotated[int,Query(ge=1,le=100)]=60,
             actor:AgentPrincipal=require_scope("jobs:read")):
        return result({"items":runtime.jobs.list(status=status,kind=kind,limit=limit)})

    @agent.get("/jobs/{job_id}",summary="读取后台任务进度")
    def job(job_id:str,actor:AgentPrincipal=require_scope("jobs:read")):
        row=runtime.jobs.get(job_id)
        if not row:
            raise HTTPException(404,"后台任务不存在")
        return result({**runtime.jobs.public(row),**({"result":json.loads(row["result_json"])} if row["result_json"] else {})})

    @agent.get("/users",summary="查找账号或显示名")
    def users(q:str="",disabled:bool|None=None,cursor:str="",limit:Annotated[int,Query(ge=1,le=100)]=40,
              actor:AgentPrincipal=require_scope("users:read")):
        users,next_cursor=runtime.accounts.page_accounts(query=q[:120],disabled=disabled,cursor=cursor[:80],limit=limit)
        return result({"items":users,"next_cursor":next_cursor})

    @agent.get("/users/{account_id}",summary="读取账号摘要")
    def user(account_id:str,actor:AgentPrincipal=require_scope("users:read")):
        target(account_id)
        return result(runtime.accounts.public_account(runtime.accounts.account_by_id(account_id)))

    @agent.patch("/users/{account_id}",summary="调整账号启用状态、显示名与配额")
    def user_update(account_id:str,payload:AgentUserChange,actor:AgentPrincipal=require_scope("users:write")):
        target(account_id)
        changes=payload.model_dump(exclude_none=True,exclude={"confirm","dry_run"})
        if payload.dry_run:
            return result({"affected":1,"changes":changes})
        if payload.disabled:
            confirmed(payload.confirm,"此操作会禁用账号并结束其会话")
        return result(deps.admin_accounts.update(account_id,**changes))

    @agent.post("/users/{account_id}/reset-password",summary="重置账号密码")
    def reset_password(account_id:str,payload:Confirmed,actor:AgentPrincipal=require_scope("users:write")):
        target(account_id)
        if payload.dry_run:
            return result({"affected":1})
        confirmed(payload.confirm,"此操作会结束现有会话并重置密码")
        password=deps.admin_accounts.reset_password(account_id)
        return JSONResponse(result({"temporary_password":password}),headers={"Cache-Control":"no-store"})

    @agent.get("/users/{account_id}/works",summary="读取某账号作品列表")
    def works(account_id:str,since:str="",kind:str="",q:str="",cursor:str="",limit:Annotated[int,Query(ge=1,le=100)]=40,
              actor:AgentPrincipal=require_scope("works:read")):
        target(account_id)
        with account_scope(account_id):
            page=deps.agent_works(kind[:40],q[:120],cursor[:80],limit)
        after=day_start(since)
        return result({**page,"works":[item for item in page["works"] if float(item.get("created_at") or 0)*1000>=after]})

    @agent.get("/users/{account_id}/works/{work_id}",summary="读取某账号作品元数据")
    def work(account_id:str,work_id:str,actor:AgentPrincipal=require_scope("works:read")):
        target(account_id)
        with account_scope(account_id):
            item=deps.agent_work(work_id)
        if not item:
            raise HTTPException(404,"作品不存在")
        return result(item)

    @agent.get("/assets/categories",summary="列出公共素材分类")
    def categories(actor:AgentPrincipal=require_scope("assets:read")):
        return result({"items":runtime.assets.categories()})

    @agent.post("/assets/categories",summary="新建公共素材分类")
    def create_category(payload:CategoryChange,actor:AgentPrincipal=require_scope("assets:write")):
        return result(runtime.assets.update_category(name=payload.name,sort=payload.sort))

    @agent.post("/assets/upload",summary="批量上传素材到公共库",description="multipart 最大 200 个文件，dry_run 只检查分类和数量。")
    async def upload(category_id:Annotated[str,Form(max_length=80)],files:Annotated[list[UploadFile],File()],
                     tags:Annotated[str,Form(max_length=2400)]="",dry_run:Annotated[bool,Form()]=False,
                     actor:AgentPrincipal=require_scope("assets:write")):
        runtime.agent_tokens.check_upload(actor.id)
        if not 1<=len(files)<=200:
            raise HTTPException(400,"每批最多上传 200 张图片")
        if not any(item["id"]==category_id for item in runtime.assets.categories()):
            raise HTTPException(404,"公共分类不存在")
        if dry_run:
            return result({"category_id":category_id,"files":len(files),"dry_run":True})
        items=await upload_public_files(runtime.assets,files,actor.owner,category_id,
                                        tags=[tag.strip()[:80] for tag in tags.split(",") if tag.strip()][:30])
        return result({"items":items})

    @agent.get("/assets/review",summary="查询审核队列")
    def review_list(status:str="pending",limit:Annotated[int,Query(ge=1,le=100)]=60,
                    actor:AgentPrincipal=require_scope("assets:read")):
        return result(runtime.assets.list(actor.owner,status=status[:24],limit=limit))

    @agent.post("/assets/review",summary="批量审核素材")
    def review(payload:AgentAssetReview,actor:AgentPrincipal=require_scope("assets:review")):
        if not 1<=len(payload.ids)<=200:
            raise HTTPException(400,"每批最多审核 200 项")
        if payload.dry_run:
            return result({"affected":len(set(payload.ids)),"action":payload.action})
        if payload.action=="reject":
            confirmed(payload.confirm,f"此操作会驳回 {len(set(payload.ids))} 项素材")
        return result({"items":runtime.assets.review(actor.owner,payload.ids,payload.action,category_id=payload.category_id,
                                                     note=payload.note,tags=payload.tags)})

    @agent.get("/styles/brands",summary="读取品牌分组")
    def style_brands(actor:AgentPrincipal=require_scope("styles:read")):
        return result({"items":runtime.styles.brands()})

    @agent.post("/styles/brands",summary="添加品牌")
    def create_style_brand(payload:StyleBrand,actor:AgentPrincipal=require_scope("styles:write")):
        return result(runtime.styles.save_brand(payload,actor.owner.account_id))

    @agent.patch("/styles/brands/{brand_id}",summary="编辑品牌")
    def update_style_brand(brand_id:str,payload:StyleBrand,actor:AgentPrincipal=require_scope("styles:write")):
        return result(runtime.styles.save_brand(payload,actor.owner.account_id,brand_id))

    @agent.get("/styles",summary="读取品牌风格")
    def styles(status:str="",style_brand_id:str="",actor:AgentPrincipal=require_scope("styles:read")):
        return result({"items":runtime.styles.admin_catalog(status,style_brand_id)})

    @agent.post("/styles/sources",summary="提交品牌风格来源")
    async def style_source(title:Annotated[str,Form(min_length=1,max_length=80)],
                           files:Annotated[list[UploadFile]|None,File()]=None,
                           prompt:Annotated[str,Form(max_length=20_000)]="",
                           style_brand_id:Annotated[str,Form(max_length=40)]="default",
                           actor:AgentPrincipal=require_scope("styles:write")):
        runtime.agent_tokens.check_upload(actor.id)
        runtime.styles.style_brand(style_brand_id)
        items=files or []
        if len(items)>12:
            raise HTTPException(400,"每组风格最多上传 12 张图片")
        blobs=[await run_in_threadpool(runtime.media.store_image,file.file,file.content_type or "") for file in items]
        source=await run_in_threadpool(runtime.styles.create_source,title,prompt,"",blobs,actor.owner.account_id,style_brand_id)
        return result(source)

    @agent.post("/styles/sources/{source_id}/analyze",summary="排队解析风格来源")
    def analyze_style(source_id:str,payload:AnalysisRequest,actor:AgentPrincipal=require_scope("styles:write")):
        source=runtime.styles.source(source_id)
        if payload.template_id and runtime.styles.admin_template(payload.template_id)["style_brand_id"]!=source["style_brand_id"]:
            raise HTTPException(400,"不能用其他品牌的来源覆盖当前风格")
        args={"source_id":source_id,**payload.model_dump()}
        job_id=runtime.jobs.enqueue("style_analysis",args,actor.actor,actor.owner.account_id,
                                    dedupe_key=json.dumps(args,sort_keys=True))
        return result(job_id=job_id)

    @agent.get("/styles/templates/{template_id}",summary="读取风格草稿")
    def style(template_id:str,actor:AgentPrincipal=require_scope("styles:read")):
        return result(runtime.styles.admin_template(template_id))

    @agent.patch("/styles/templates/{template_id}",summary="保存风格草稿")
    def save_style(template_id:str,payload:StyleDraft,actor:AgentPrincipal=require_scope("styles:write")):
        return result(runtime.styles.save_draft(payload,actor.owner.account_id,template_id))

    @agent.post("/styles/templates/{template_id}/publish",summary="发布风格新版本")
    def publish_style(template_id:str,payload:PublishNote,actor:AgentPrincipal=require_scope("styles:write")):
        return result(runtime.styles.publish(template_id,actor.owner.account_id,payload.change_note))

    @agent.post("/styles/templates/{template_id}/trial-generate",summary="试生成品牌风格样图")
    async def trial_style(template_id:str,payload:TrialGenerate,actor:AgentPrincipal=require_scope("styles:write")):
        draft=runtime.styles.admin_template(template_id)["draft"]
        compiled=draft["compiled"]
        prompt="\n\n".join(item for item in (payload.prompt,compiled["positive"]) if item)
        refs=[{"url":style_image_url(item),"kind":"image","role":"style"} for item in compiled["reference_images"]]
        with account_scope(actor.owner.account_id):
            samples=await deps.trial_generate_style(prompt,payload.provider_id,payload.model,refs,payload.count)
        stored=[]
        for path in samples:
            with open(path,"rb") as handle:
                blob=await run_in_threadpool(runtime.media.store_image,handle)
            with runtime.store.write() as db:
                runtime.media.add_reference(db,f"style-trial:{template_id}",blob,actor.owner.account_id,"admin")
            stored.append({"sha":blob.sha,"ext":blob.ext,"url":blob.url})
        return result({"items":stored})

    @agent.get("/viral/cases",summary="查询案例库")
    def cases(category:str="",channel:str="",label:str="",limit:Annotated[int,Query(ge=1,le=100)]=50,
              actor:AgentPrincipal=require_scope("viral:read")):
        return result(runtime.viral.list_cases(category=category[:120],channel=channel[:120],label=label[:20],limit=limit))

    @agent.post("/viral/cases",summary="录入案例和图片")
    async def create_case(payload_json:Annotated[str,Form(max_length=20_000)],files:Annotated[list[UploadFile],File()],
                          actor:AgentPrincipal=require_scope("viral:write")):
        runtime.agent_tokens.check_upload(actor.id)
        if not 1<=len(files)<=8:
            raise HTTPException(400,"需要 1 到 8 张案例图片")
        try:
            payload=CaseDraft.model_validate_json(payload_json)
        except ValidationError as exc:
            raise HTTPException(422,"案例数据没有通过格式校验") from exc
        blobs=[await run_in_threadpool(runtime.media.store_image,file.file,file.content_type or "") for file in files]
        saved=await run_in_threadpool(runtime.viral.save_case,payload,actor.owner.account_id,blobs)
        return result(saved)

    @agent.get("/viral/models",summary="读取评分模型版本")
    def models(actor:AgentPrincipal=require_scope("viral:read")):
        return result({"items":runtime.viral.model_versions()})

    @agent.post("/viral/cases/import/preview",summary="预检案例表格和图片包")
    async def preview_cases(csv_file:Annotated[UploadFile,File()],images:Annotated[UploadFile,File()],
                            mapping:Annotated[str,Form(max_length=8000)]="{}",
                            actor:AgentPrincipal=require_scope("viral:write")):
        runtime.agent_tokens.check_upload(actor.id)
        try:
            fields=json.loads(mapping)
        except ValueError as exc:
            raise HTTPException(422,"CSV 列映射格式无效") from exc
        data=await run_in_threadpool(runtime.case_importer.preview,csv_file.file,images.file,fields,
                                     csv_file.filename or "cases.csv",actor.owner.account_id)
        return result(data)

    @agent.post("/viral/cases/import/commit",summary="提交已预检的案例批次")
    def import_cases(payload:AgentImportCommit,actor:AgentPrincipal=require_scope("viral:write")):
        report=runtime.case_importer.report(payload.import_id)
        if report["status"]=="committed":
            return result(report)
        if payload.dry_run:
            return result({"affected":report["total"]-report["failed"]})
        confirmed(payload.confirm,"此操作会导入案例并排队进行特征提取")
        job_id=runtime.jobs.enqueue("viral_case_import",{"id":payload.import_id},actor.actor,actor.owner.account_id,
                                    dedupe_key=payload.import_id)
        return result(job_id=job_id)

    @agent.post("/viral/models/{model_id}/{version}/backtest",summary="提交评分回测任务")
    def backtest(model_id:str,version:int,actor:AgentPrincipal=require_scope("viral:write")):
        runtime.viral.model(model_id,version)
        return result(job_id=runtime.jobs.enqueue("viral_backtest",{"model_id":model_id,"model_version":version},
                                               actor.actor,actor.owner.account_id,dedupe_key=f"{model_id}:{version}"))

    @agent.post("/viral/models/{model_id}/{version}/activate",summary="启用评分模型版本")
    def activate(model_id:str,version:int,payload:Confirmed,actor:AgentPrincipal=require_scope("viral:write")):
        runtime.viral.model(model_id,version)
        if payload.dry_run:
            return result({"model_id":model_id,"version":version})
        confirmed(payload.confirm,"此操作会切换新评估使用的评分版本")
        return result(runtime.viral.activate(model_id,version))

    @agent.get("/assessments",summary="按账号、时间和分数查询潜力评估")
    def assessments(account_id:str="",since:str="",min_score:Annotated[float,Query(ge=0,le=100)]=0,
                    sort:Literal["-overall","overall","latest"]="latest",limit:Annotated[int,Query(ge=1,le=100)]=50,
                    actor:AgentPrincipal=require_scope("assessments:read")):
        return result({"items":runtime.assessments.agent_list(account_id[:80],day_start(since),min_score,sort,limit)})

    @agent.get("/assessments/{assessment_id}",summary="读取指定评估报告")
    def report(assessment_id:str,actor:AgentPrincipal=require_scope("assessments:read")):
        return result(runtime.assessments.report(assessment_id,actor.owner,admin=True))

    @agent.post("/assessments",summary="以指定账号的额度发起评估")
    def assessment(payload:AgentAssessment,actor:AgentPrincipal=require_scope("assessments:run")):
        owner=target(payload.account_id)
        with account_scope(owner.account_id):
            started=runtime.assessments.start(owner,payload,triggered="agent")
        return result({key:value for key,value in started.items() if key!="job_id"},job_id=started.get("job_id"))

    @agent.post("/feedback",summary="回填已投放作品的数据")
    def feedback(payload:FeedbackEntry,actor:AgentPrincipal=require_scope("feedback:write")):
        saved=runtime.feedback.submit(payload,actor.owner.account_id)
        return result({"id":saved["id"]},job_id=saved["job_id"])

    @agent.get("/feedback/pending",summary="读取待回填的已投放作品")
    def pending(actor:AgentPrincipal=require_scope("feedback:write")):
        return result({"items":runtime.feedback.pending()})

    @agent.post("/feedback/import/preview",summary="预检投放回填表格")
    async def preview_feedback(csv_file:Annotated[UploadFile,File()],actor:AgentPrincipal=require_scope("feedback:write")):
        runtime.agent_tokens.check_upload(actor.id)
        return result(await run_in_threadpool(runtime.feedback.import_preview,await csv_file.read(2_000_001)))

    @agent.post("/feedback/import/commit",summary="提交回填表格")
    def import_feedback(payload:AgentImportCommit,actor:AgentPrincipal=require_scope("feedback:write")):
        report=runtime.feedback.import_report(payload.import_id)
        if report["status"]=="committed":
            return result(report)
        if payload.dry_run:
            return result({"affected":report["ready"]})
        confirmed(payload.confirm,"此操作会批量改写投放回填记录")
        job_id=runtime.jobs.enqueue("feedback_import",{"id":payload.import_id},actor.actor,actor.owner.account_id,
                                    dedupe_key=payload.import_id)
        return result(job_id=job_id)

    @agent.get("/showcase",summary="查看爆款展示条目")
    def showcase_list(actor:AgentPrincipal=require_scope("showcase:write")):
        return result(runtime.showcase.listing(admin=True))

    @agent.post("/showcase",summary="发布爆款展示条目")
    def showcase_add(payload:ShowcaseDraft,actor:AgentPrincipal=require_scope("showcase:write")):
        return result(runtime.showcase.save(payload,actor.owner.account_id))

    @agent.patch("/showcase/{entry_id}",summary="调整爆款展示内容")
    def showcase_update(entry_id:str,payload:ShowcaseDraft,actor:AgentPrincipal=require_scope("showcase:write")):
        return result(runtime.showcase.save(payload,actor.owner.account_id,entry_id))

    @agent.delete("/showcase/{entry_id}",summary="删除爆款展示条目")
    def showcase_remove(entry_id:str,payload:Confirmed,actor:AgentPrincipal=require_scope("showcase:write")):
        runtime.showcase.admin(entry_id)
        if payload.dry_run:
            return result({"affected":1})
        confirmed(payload.confirm,"此操作会撤下展示条目")
        runtime.showcase.remove(entry_id)
        return result()

    @agent.get("/providers",summary="读取供应商和模型配置")
    def providers(actor:AgentPrincipal=require_scope("providers:read")):
        return result({"items":deps.agent_providers()})

    @agent.patch("/providers/{provider_id}",summary="更新供应商配置")
    def update_provider(provider_id:str,request:Request,data:Annotated[dict,Body()],
                        actor:AgentPrincipal=require_scope("providers:write")):
        confirm=data.pop("confirm",False)
        dry_run=data.pop("dry_run",False)
        forbidden={"api_key","wallet_api_key","volcengine_access_key_id","volcengine_secret_access_key"}
        if forbidden.intersection(data):
            raise HTTPException(400,"请通过专用密钥接口设置供应商密钥")
        if dry_run is True:
            return result({"provider_id":provider_id,"fields":sorted(data)})
        confirmed(confirm is True,"此操作会修改共用的供应商配置")
        with account_scope(actor.owner.account_id):
            return result(deps.agent_save_provider(provider_id,data,request))

    @agent.put("/providers/{provider_id}/secret",summary="写入供应商密钥")
    def provider_secret(provider_id:str,request:Request,data:Annotated[dict,Body()],
                        actor:AgentPrincipal=require_scope("providers:write")):
        secret=data.get("value")
        if not isinstance(secret,str) or not 1<=len(secret.strip())<=8000:
            raise HTTPException(422,"密钥值不符合要求")
        if data.get("dry_run") is True:
            return result({"provider_id":provider_id,"configured":None})
        confirmed(data.get("confirm") is True,"此操作会更换共用的供应商密钥")
        with account_scope(actor.owner.account_id):
            deps.agent_save_provider(provider_id,{"api_key":secret},request)
        return result({"provider_id":provider_id,"configured":True})

    @agent.post("/providers/{provider_id}/test",summary="测试已保存的供应商连接")
    async def test_provider(provider_id:str,actor:AgentPrincipal=require_scope("providers:read")):
        with account_scope(actor.owner.account_id):
            return result(await deps.agent_test_provider(provider_id))

    @agent.get("/settings",summary="读取允许调整的平台设置")
    def settings(actor:AgentPrincipal=require_scope("settings:write")):
        return result(runtime.config.model_dump(include=set(settings_model.model_fields)))

    @agent.patch("/settings",summary="修改平台设置")
    def update_settings(data:Annotated[dict,Body()],actor:AgentPrincipal=require_scope("settings:write")):
        try:
            values=settings_model.model_validate(data).model_dump(exclude_none=True)
        except ValidationError as exc:
            raise HTTPException(422,"平台设置不符合要求") from exc
        runtime.update_settings(values)
        return result(runtime.config.model_dump(include=set(settings_model.model_fields)))

    @agent.get("/usage",summary="查询平台用量")
    def usage(after:Annotated[datetime.date|None,Query(alias="from")]=None,
              before:Annotated[datetime.date|None,Query(alias="to")]=None,
              group:Literal["account","model","day"]="account",actor:AgentPrincipal=require_scope("usage:read")):
        end=before or datetime.date.today()
        start=after or end-datetime.timedelta(days=29)
        return result({"items":runtime.usage.summarize(start.isoformat(),end.isoformat(),group)})

    @agent.get("/audit",summary="读取操作审计")
    def audit(actor_filter:Annotated[str,Query(alias="actor")]="",since:str="",limit:Annotated[int,Query(ge=1,le=100)]=50,
              actor:AgentPrincipal=require_scope("audit:read")):
        return result(runtime.audit.list(actor=actor_filter[:120],since=day_start(since),limit=limit))

    router.include_router(agent)


def is_agent_path(path:str) -> bool:
    return path.startswith(PREFIX+"/")


def is_agent_header(value:str) -> bool:
    return value.lower().startswith("bearer "+TOKEN_PREFIX)
