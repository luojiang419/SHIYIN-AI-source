from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ..accounts import AccountIdentity
from .jobs import PermanentJobError
from .media import MIME_TYPES


AssetState = Literal["", "pending", "approved", "rejected", "archived"]
ShortText = Annotated[str, Field(max_length=80)]
ItemId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,80}$")]


class AssetSubmission(BaseModel):
    item_ids: list[ItemId] = Field(min_length=1, max_length=200)
    category_id: ItemId
    note: str = Field(default="", max_length=500)


class ReviewDecision(BaseModel):
    ids: list[ItemId] = Field(min_length=1)
    action: Literal["approve", "reject"]
    category_id: ItemId | None = None
    note: str = Field(default="", max_length=500)
    tags: list[ShortText] | None = Field(default=None, max_length=30)


class CategoryChange(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    sort: int | None = Field(default=None, ge=0, le=10_000)
    archived: bool = False


class AssetTagUpdate(BaseModel):
    ids: list[ItemId] = Field(min_length=1, max_length=200)
    tags: list[ShortText] = Field(max_length=30)


class ImportSelection(BaseModel):
    library_id: ItemId = "default"
    category_ids: list[ItemId] = Field(min_length=1, max_length=100)


async def upload_public_files(assets, files, identity, category_id, *, note="", tags=None):
    if not 1 <= len(files) <= 200:
        raise HTTPException(400, "每次可以上传 1 到 200 张图片")
    parts = []
    for file in files:
        parts.append(await run_in_threadpool(assets.prepare, file.file, file.filename or "", file.content_type or ""))
    return await run_in_threadpool(lambda: assets.submit(parts, identity, category_id, note=note, tags=tags))


def include_asset_routes(router: APIRouter, deps, live_platform) -> None:
    runtime = deps.platform

    def prepare_item(item):
        source = deps.resolve_asset_url(item.get("url", ""))
        if not source or not Path(source).is_file():
            raise HTTPException(404, "个人素材文件不存在")
        with Path(source).open("rb") as handle:
            return runtime.assets.prepare(handle, item.get("name") or Path(source).name)

    @router.get("/platform-media/{name}")
    def media(name: str, request: Request, w: Annotated[int, Query(ge=0, le=2048)] = 0):
        platform = live_platform()
        identity = deps.identity(request)
        path = platform.media.for_identity(name, identity)
        if not path:
            raise HTTPException(404, "平台媒体不存在")
        selected = platform.media.thumbnail(path, w)
        return FileResponse(selected, media_type=MIME_TYPES[selected.suffix[1:]], headers={
            "Cache-Control": "private, no-cache", "Vary": "Cookie", "X-Content-Type-Options": "nosniff",
        })

    @router.get("/api/platform/assets/categories")
    def public_categories(request: Request):
        deps.identity(request)
        return {"items": live_platform().assets.categories()}

    @router.get("/api/platform/assets/mine")
    def my_uploads(request: Request, status: AssetState = "", cursor: str = "",
                   limit: Annotated[int, Query(ge=1, le=100)] = 60):
        identity = deps.identity(request)
        return live_platform().assets.list(identity, mine=True, status=status, cursor=cursor, limit=limit)

    @router.post("/api/platform/assets/submit", status_code=201)
    def submit_existing(payload: AssetSubmission, request: Request):
        identity = deps.identity(request)
        assets = live_platform().assets
        personal = deps.load_personal_assets()
        items = {item["id"]: item for library in personal.get("libraries", [])
                 for category in library.get("categories", []) for item in category.get("items", [])}
        if any(item_id not in items for item_id in payload.item_ids):
            raise HTTPException(404, "有个人素材不存在")
        parts = [prepare_item(items[item_id]) for item_id in dict.fromkeys(payload.item_ids)]
        return {"items": assets.submit(parts, identity, payload.category_id, note=payload.note)}

    @router.delete("/api/platform/assets/{item_id}")
    def archive_asset(item_id: str, request: Request):
        identity = deps.identity(request)
        live_platform().assets.archive([item_id], identity)
        return {"ok": True}

    @router.get("/api/admin/platform/assets/review")
    def review_queue(request: Request, status: AssetState = "pending", category: str = "", owner: str = "",
                     cursor: str = "", limit: Annotated[int, Query(ge=1, le=100)] = 60):
        identity = deps.require_admin(request)
        return live_platform().assets.list(identity, status=status, category=category, owner=owner, cursor=cursor, limit=limit)

    @router.post("/api/admin/platform/assets/review")
    def decide(payload: ReviewDecision, request: Request):
        identity = deps.require_admin(request)
        items = live_platform().assets.review(identity, payload.ids, payload.action, category_id=payload.category_id,
                                              note=payload.note, tags=payload.tags)
        return {"items": items}

    @router.get("/api/admin/platform/assets/pending-count")
    def pending_count(request: Request):
        deps.require_admin(request)
        return {"count": live_platform().assets.pending_count()}

    @router.patch("/api/admin/platform/assets/items")
    def tag_items(payload: AssetTagUpdate, request: Request):
        deps.require_admin(request)
        return {"updated": live_platform().assets.update_items(payload.ids, tags=payload.tags)}

    @router.post("/api/admin/platform/assets/upload", status_code=201)
    async def admin_upload(request: Request, category_id: Annotated[str, Form(max_length=80)],
                           files: Annotated[list[UploadFile], File()], tags: Annotated[str, Form(max_length=2400)] = ""):
        identity = deps.require_admin(request)
        values = [part.strip()[:80] for part in tags.split(",") if part.strip()]
        if len(values) > 30:
            raise HTTPException(400, "标签最多 30 个")
        return {"items": await upload_public_files(live_platform().assets, files, identity, category_id, tags=values)}

    @router.get("/api/admin/platform/assets/categories")
    def manage_categories(request: Request):
        deps.require_admin(request)
        return {"items": live_platform().assets.categories(include_archived=True)}

    @router.post("/api/admin/platform/assets/categories", status_code=201)
    def create_category(payload: CategoryChange, request: Request):
        deps.require_admin(request)
        return {"category": live_platform().assets.update_category(name=payload.name, sort=payload.sort)}

    @router.patch("/api/admin/platform/assets/categories/{category_id}")
    def change_category(category_id: str, payload: CategoryChange, request: Request):
        deps.require_admin(request)
        return {"category": live_platform().assets.update_category(category_id, **payload.model_dump())}

    @router.post("/api/admin/platform/assets/import-personal", status_code=202)
    def import_personal(payload: ImportSelection, request: Request):
        identity = deps.require_admin(request)
        platform = live_platform()
        job = platform.jobs.enqueue("asset_import", payload.model_dump(), f"account:{identity.account_id}",
                                    identity.account_id, dedupe_key=payload.model_dump_json())
        return {"job_id": job}

    def import_job(ctx, payload):
        account = runtime.accounts.account_by_id(ctx.account_id or "")
        if not account or account["role"] != "admin" or account["disabled"]:
            raise PermanentJobError("导入操作需要管理员权限")
        identity = AccountIdentity(account["id"], account["account"], account["role"], account["folder_name"], account["display_name"])
        libraries = deps.load_personal_assets().get("libraries", [])
        library = next((entry for entry in libraries if entry["id"] == payload["library_id"]), None)
        if library is None:
            raise PermanentJobError("个人素材库不存在")
        public = {category["spec_key"] or category["name"]: category for category in runtime.assets.categories()}
        categories = [cat for cat in library.get("categories", []) if cat["id"] in payload["category_ids"]]
        done = skipped = 0
        for index, category in enumerate(categories):
            ctx.progress(index / len(categories), category["name"])
            match = public.get(category["id"]) or public.get(category["name"])
            target = match or runtime.assets.update_category(name=category["name"])
            public[category["name"]] = target
            for item in category.get("items", []):
                ctx.check_cancelled()
                try:
                    runtime.assets.submit([prepare_item(item)], identity, target["id"])
                    done += 1
                except HTTPException:
                    skipped += 1
        return {"items": done, "skipped": skipped}

    runtime.jobs.register_handler("asset_import", import_job)
