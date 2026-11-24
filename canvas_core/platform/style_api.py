from __future__ import annotations

import json
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from .style_schema import Structured, StyleRef, Text
from .styles import StyleBrand, StyleDraft, style_image_url


class AnalysisRequest(Structured):
    model: str = Field(default="", max_length=200)
    template_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class PublishNote(Structured):
    change_note: str = Field(default="", max_length=500)


class StylePreview(Structured):
    style: StyleRef
    prompt: str = Field(default="", max_length=20_000)
    operation: str = Field(default="", max_length=80)
    model: str = Field(default="", max_length=200)
    surface: Literal["online", "canvas", "ecommerce", "assistant"] = "online"
    references: list[dict] = Field(default_factory=list, max_length=32)


class TrialGenerate(Structured):
    provider_id: str = Field(default="", max_length=100)
    model: str = Field(default="", max_length=200)
    prompt: Text = ""
    count: int = Field(default=2, ge=1, le=4)


def include_style_routes(router: APIRouter, deps, live_platform) -> None:
    def library():
        return live_platform().styles

    @router.get("/api/admin/platform/styles/brands")
    def list_brands(request: Request):
        deps.require_admin(request)
        return {"items":library().brands()}

    @router.post("/api/admin/platform/styles/brands", status_code=201)
    def create_brand(payload: StyleBrand, request: Request):
        identity = deps.require_admin(request)
        return {"brand":library().save_brand(payload, identity.account_id)}

    @router.put("/api/admin/platform/styles/brands/{brand_id}")
    def update_brand(brand_id: str, payload: StyleBrand, request: Request):
        identity = deps.require_admin(request)
        return {"brand":library().save_brand(payload, identity.account_id, brand_id)}

    @router.get("/api/platform/style-brands")
    def public_brands(request: Request):
        deps.identity(request)
        return {"items":library().brands(public=True)}

    @router.get("/api/platform/styles")
    def list_public(request: Request, category: str = "", q: str = "",
                    cursor: str = "", limit: Annotated[int, Query(ge=1, le=100)] = 40,
                    style_brand_id: Annotated[str, Query(max_length=40)] = ""):
        deps.identity(request)
        return library().catalog(category=category[:80], query=q[:120], cursor=cursor[:80], limit=limit,
                                 style_brand_id=style_brand_id)

    @router.get("/api/platform/styles/{template_id}")
    def show_public(template_id: str, request: Request):
        deps.identity(request)
        return {"style": library().public_template(template_id)}

    @router.post("/api/platform/styles/preview-apply")
    def preview(payload: StylePreview, request: Request):
        identity = deps.identity(request)
        result = library().apply(payload.style, payload.prompt, payload.operation, payload.model,
                                 payload.references, surface=payload.surface)
        if not identity.is_admin and not result["disclose_prompt"]:
            result["prompt"] = payload.prompt
            result["negative"] = ""
            result["notes"].append("管理员未公开该风格的内部提示词，生成时仍会应用风格。")
        return result

    @router.post("/api/admin/platform/styles/sources", status_code=201)
    async def source(request: Request, title: Annotated[str, Form(min_length=1, max_length=80)],
                     prompt: Annotated[str, Form(max_length=20_000)] = "",
                     note: Annotated[str, Form(max_length=1000)] = "",
                     style_brand_id: Annotated[str, Form(max_length=40)] = "default",
                     files: Annotated[list[UploadFile] | None, File()] = None):
        identity = deps.require_admin(request)
        style = library()
        style.style_brand(style_brand_id)
        items = files or []
        if len(items)>12:
            raise HTTPException(400, "每个风格来源最多 12 张图片")
        blobs = [await run_in_threadpool(style.media.store_image, file.file, file.content_type or "") for file in items]
        return {"source": await run_in_threadpool(style.create_source, title, prompt, note, blobs, identity.account_id,
                                                  style_brand_id)}

    @router.post("/api/admin/platform/styles/sources/{source_id}/analyze", status_code=202)
    def start_analysis(source_id: str, payload: AnalysisRequest, request: Request):
        identity = deps.require_admin(request)
        platform = live_platform()
        source = platform.styles.source(source_id)
        if payload.template_id:
            template = platform.styles.admin_template(payload.template_id)
            if source["style_brand_id"] != template["style_brand_id"]:
                raise HTTPException(400, "不能用其他品牌的来源覆盖当前风格")
        data = {"source_id": source_id, **payload.model_dump()}
        job_id = platform.jobs.enqueue("style_analysis", data, f"account:{identity.account_id}",
                                       identity.account_id, dedupe_key=json.dumps(data, sort_keys=True))
        return {"job_id": job_id}

    @router.post("/api/admin/platform/styles/templates/{template_id}/samples", status_code=202)
    async def append_samples(template_id: str, request: Request, files: Annotated[list[UploadFile], File()]):
        actor = deps.require_admin(request)
        platform = live_platform()
        template = platform.styles.admin_template(template_id)
        draft = template['draft']
        if not 1 <= len(files) <= 12:
            raise HTTPException(400, '每批可追加 1 至 12 张图片')
        prior = platform.styles.source(draft['source_id']) if draft.get('source_id') else None
        blobs = [await run_in_threadpool(platform.media.store_image, item.file, item.content_type or '') for item in files]
        source = await run_in_threadpool(platform.styles.create_source, draft['name'],
            prior['prompt_text'] if prior else draft['compiled']['positive'], prior['note'] if prior else '',
            blobs, actor.account_id, template['style_brand_id'], prior)
        job = platform.jobs.enqueue('style_analysis', {'source_id':source['id'], 'template_id':template_id,
            'expected_updated_at':template['updated_at']}, f'account:{actor.account_id}', actor.account_id)
        return {'job_id':job}

    @router.post("/api/admin/platform/styles/batch", status_code=202)
    async def batch(request: Request, manifest: Annotated[str, Form(max_length=12_000)],
                    files: Annotated[list[UploadFile], File()]):
        class Group(Structured):
            title: str = Field(min_length=1, max_length=80)
            style_brand_id: str = Field(default="default", max_length=40)
            filenames: list[str] = Field(min_length=1, max_length=12)
        identity = deps.require_admin(request)
        platform = live_platform()
        try:
            parsed = json.loads(manifest)
            if not isinstance(parsed, list) or not 1 <= len(parsed) <= 20 or len(files)>120:
                raise ValueError()
            groups = [Group.model_validate(item) for item in parsed]
        except (TypeError, ValueError) as exc:
            raise HTTPException(400, "批量风格分组无效") from exc
        by_name = {file.filename: file for file in files}
        for group in groups:
            platform.styles.style_brand(group.style_brand_id)
        file_ids = [name for group in groups for name in group.filenames]
        if len(set(file_ids)) != len(file_ids) or any(name not in by_name for name in file_ids):
            raise HTTPException(400, "请为每张图片提供唯一的清单文件名")
        result = []
        for group in groups:
            blobs = []
            for name in group.filenames:
                file = by_name[name]
                blobs.append(await run_in_threadpool(platform.media.store_image, file.file, file.content_type or ""))
            created = await run_in_threadpool(platform.styles.create_source, group.title, "", "", blobs, identity.account_id,
                                             group.style_brand_id)
            job_id = platform.jobs.enqueue("style_analysis", {"source_id":created["id"]}, f"account:{identity.account_id}",
                                           identity.account_id, dedupe_key=created["id"])
            result.append({"source_id": created["id"], "job_id": job_id})
        return {"items": result}

    @router.get("/api/admin/platform/styles/templates")
    def list_admin(request: Request, status: Literal["", "draft", "published", "archived"] = "",
                   style_brand_id: Annotated[str, Query(max_length=40)] = ""):
        deps.require_admin(request)
        return {"items": library().admin_catalog(status, style_brand_id)}

    @router.post("/api/admin/platform/styles/templates", status_code=201)
    def create_draft(payload: StyleDraft, request: Request):
        identity = deps.require_admin(request)
        return {"template": library().save_draft(payload, identity.account_id)}

    @router.get("/api/admin/platform/styles/templates/{template_id}")
    def get_draft(template_id: str, request: Request):
        deps.require_admin(request)
        return {"template": library().admin_template(template_id)}

    @router.put("/api/admin/platform/styles/templates/{template_id}")
    def update_draft(template_id: str, payload: StyleDraft, request: Request):
        identity = deps.require_admin(request)
        return {"template": library().save_draft(payload, identity.account_id, template_id)}

    @router.post("/api/admin/platform/styles/templates/{template_id}/publish")
    def publish(template_id: str, payload: PublishNote, request: Request):
        identity = deps.require_admin(request)
        return {"style": library().publish(template_id, identity.account_id, payload.change_note)}

    @router.post("/api/admin/platform/styles/templates/{template_id}/archive")
    def archive(template_id: str, request: Request):
        deps.require_admin(request)
        library().archive(template_id)
        return {"ok": True}

    @router.get("/api/admin/platform/styles/templates/{template_id}/versions")
    def versions(template_id: str, request: Request):
        deps.require_admin(request)
        return {"items": library().versions(template_id)}

    @router.post("/api/admin/platform/styles/templates/{template_id}/trial-generate")
    async def trial_generate(template_id: str, payload: TrialGenerate, request: Request):
        identity = deps.require_admin(request)
        platform = live_platform()
        draft = platform.styles.admin_template(template_id)["draft"]
        compiled = draft["compiled"]
        prompt = "\n\n".join(value for value in (payload.prompt, compiled["positive"], compiled.get("negative") and
                                                   "避免：" + compiled["negative"]) if value)
        if not prompt:
            raise HTTPException(400, "请输入试生成主题或先完成风格提示词")
        refs = [{"url": style_image_url(item), "kind": "image", "role": "style"} for item in compiled["reference_images"]]
        paths = await deps.trial_generate_style(prompt, payload.provider_id, payload.model, refs, payload.count)
        blobs = []
        for path in paths:
            with open(path, "rb") as handle:
                blobs.append(await run_in_threadpool(platform.media.store_image, handle))
        with platform.store.write() as db:
            for blob in blobs:
                platform.media.add_reference(db, f"style-trial:{template_id}", blob, identity.account_id, "admin")
        return {"items": [{"sha": blob.sha, "ext": blob.ext, "url": blob.url} for blob in blobs]}

    deps.platform.jobs.register_handler("style_analysis", deps.platform.styles.analyze_job)
