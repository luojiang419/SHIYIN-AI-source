"""共享相关 HTTP 接口。所有路径都经过 main.py 的登录中间件（不加入 PUBLIC_HTTP_PATHS）。

同步的 SQLite / 文件操作统一放在 asyncio.to_thread，不占用事件循环。
"""
from __future__ import annotations

import asyncio
import mimetypes
from typing import Any, Callable, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from .sharing_service import SharingError, SharingService
from .sharing_store import normalize_text

# 共享媒体直接引用作者的原文件，内容可能被作者更新：每次用 ETag 重新验证（未变化返回 304，不重传）。
SHARED_MEDIA_CACHE_CONTROL = "private, no-cache"


class ShareProjectRequest(BaseModel):
    canvas_id: str = Field(min_length=1, max_length=80)


class ForkRequest(BaseModel):
    project: str = Field(default="", max_length=80)


class ShareWorkRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    name: str = Field(default="", max_length=160)
    source_canvas_id: str = Field(default="", max_length=80)


def create_router(
    service_getter: Callable[[], SharingService],
    request_identity: Callable[[Request], Any],
    *,
    personal_search: Callable[[str, int], list[dict[str, Any]]],
    canvas_title: Callable[[str], str],
    canvas_summary: Callable[[dict[str, Any]], dict[str, Any]],
) -> APIRouter:
    router = APIRouter()

    def service() -> SharingService:
        value = service_getter()
        if value is None:
            raise HTTPException(status_code=503, detail="共享服务尚未就绪")
        return value

    async def call(func: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        try:
            return await asyncio.to_thread(func, *args, **kwargs)
        except SharingError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    def public_project(item: dict[str, Any], viewer_id: str) -> dict[str, Any]:
        mine = item["owner_id"] == viewer_id
        result = {key: item.get(key) for key in (
            "id", "owner_id", "owner_name", "title", "cover_url", "node_count", "image_count", "video_count",
            "status", "revision", "fork_count", "forked_from", "shared_at", "updated_at", "skipped_count")}
        result["is_mine"] = mine
        if mine:
            result["canvas_id"] = item["canvas_id"]
            result["last_error"] = item.get("last_error", "")
        return result

    def public_work(item: dict[str, Any], viewer_id: str) -> dict[str, Any]:
        result = {key: item.get(key) for key in (
            "id", "owner_id", "owner_name", "sha", "url", "kind", "name", "source_canvas_title",
            "width", "height", "duration", "size", "shared_at")}
        result["is_mine"] = item["owner_id"] == viewer_id
        return result

    # ---- 共享项目 ----
    @router.post("/api/shared/projects")
    async def share_project(payload: ShareProjectRequest, request: Request):
        identity = request_identity(request)
        share, _created = await call(service().share_canvas, identity.account_id, identity.display_name or identity.account, payload.canvas_id)
        return {"share": public_project(share, identity.account_id)}

    @router.get("/api/shared/projects/mine-index")
    async def mine_index(request: Request):
        identity = request_identity(request)
        svc = service()

        def build() -> dict[str, Any]:
            shares = svc.store.mine_index(identity.account_id)
            for canvas_id, progress in svc.progress_for(identity.account_id).items():
                if canvas_id in shares:
                    shares[canvas_id]["progress"] = progress
            return {
                "shares": shares,
                "forks": svc.store.fork_status(identity.account_id),
                "counts": svc.store.project_counts(),
                "work_keys": svc.store.work_keys(identity.account_id),
            }
        return await call(build)

    @router.get("/api/shared/projects")
    async def list_projects(request: Request, cursor: str = "", limit: int = 60, owner: str = "", mine: int = 0,
                            q: str = "", sort: str = "updated"):
        identity = request_identity(request)
        svc = service()
        page = await call(
            svc.store.list_projects, viewer_id=identity.account_id, cursor=cursor[:120], limit=limit,
            owner_id=owner[:80], mine=bool(mine), query=q[:80], sort="forks" if sort == "forks" else "updated")
        return {"items": [public_project(item, identity.account_id) for item in page["items"]],
                "next_cursor": page["next_cursor"]}

    @router.get("/api/shared/projects/{share_id}")
    async def project_detail(share_id: str, request: Request):
        identity = request_identity(request)
        detail = await call(service().project_detail, share_id, identity.account_id, is_admin=identity.is_admin)
        return {"share": public_project(detail["share"], identity.account_id), "resources": detail["resources"],
                "revision": detail["revision"]}

    @router.get("/api/shared/projects/{share_id}/download-all")
    async def download_all(share_id: str, request: Request):
        identity = request_identity(request)
        detail = await call(service().project_detail, share_id, identity.account_id, is_admin=identity.is_admin)
        return {"title": detail["share"]["title"], "items": [
            {"url": item["url"], "kind": item["kind"], "name": item.get("name", ""), "ext": item["url"].rsplit(".", 1)[-1]}
            for item in detail["resources"]]}

    @router.delete("/api/shared/projects/{share_id}")
    async def unshare_project(share_id: str, request: Request):
        identity = request_identity(request)
        removed = await call(service().unshare, share_id, identity.account_id, is_admin=identity.is_admin)
        return {"ok": True, "removed": bool(removed)}

    @router.post("/api/shared/projects/{share_id}/fork")
    async def fork_project(share_id: str, payload: ForkRequest, request: Request):
        identity = request_identity(request)
        result = await call(service().fork, share_id, identity.account_id, identity.display_name or identity.account, payload.project,
                            is_admin=identity.is_admin)
        if "canvas" in result:
            return {"canvas": canvas_summary(result["canvas"])}
        return result

    @router.get("/api/shared/forks/{task_id}")
    async def fork_job(task_id: str, request: Request):
        identity = request_identity(request)
        job = await call(service().fork_job, task_id, identity.account_id)
        canvas = job.pop("canvas", None)
        return {**job, **({"canvas": canvas_summary(canvas)} if canvas else {})}

    # ---- 共享作品 ----
    @router.post("/api/shared/works")
    async def share_work(payload: ShareWorkRequest, request: Request):
        identity = request_identity(request)
        title = await asyncio.to_thread(canvas_title, payload.source_canvas_id) if payload.source_canvas_id else ""
        work, _ = await call(service().share_work, identity.account_id, identity.display_name or identity.account, payload.url,
                             name=payload.name, source_canvas_title=title)
        return {"work": public_work(work, identity.account_id)}

    @router.get("/api/shared/works/mine-index")
    async def works_mine_index(request: Request):
        identity = request_identity(request)
        keys = await call(service().store.work_keys, identity.account_id)
        return {"keys": keys}

    @router.get("/api/shared/works")
    async def list_works(request: Request, kind: str = "", cursor: str = "", limit: int = 80, mine: int = 0, q: str = ""):
        identity = request_identity(request)
        page = await call(service().store.list_works, viewer_id=identity.account_id, kind=kind, cursor=cursor[:120],
                          limit=limit, mine=bool(mine), query=q[:80])
        return {"items": [public_work(item, identity.account_id) for item in page["items"]],
                "next_cursor": page["next_cursor"]}

    @router.delete("/api/shared/works/{work_id}")
    async def unshare_work(work_id: str, request: Request):
        identity = request_identity(request)
        removed = await call(service().unshare_work, work_id, identity.account_id, is_admin=identity.is_admin)
        return {"ok": True, "removed": bool(removed)}

    @router.post("/api/shared/works/{work_id}/import")
    async def import_work(work_id: str, request: Request):
        identity = request_identity(request)
        return await call(service().import_work, work_id, identity.account_id)

    # ---- 搜索 ----
    @router.get("/api/canvas-search")
    async def canvas_search(request: Request, q: str = "", limit: int = 20):
        identity = request_identity(request)
        text = str(q or "")[:80]
        if not normalize_text(text.lstrip("@＠")):
            return {"personal": [], "shared": [], "owners": [], "took_ms": 0}
        result = await call(service().search, identity.account_id, text, limit, personal_search)
        result["shared"] = [public_project(item, identity.account_id) for item in result["shared"]]
        return result

    # ---- 管理 ----
    @router.get("/api/shared/usage")
    async def usage(request: Request):
        identity = request_identity(request)
        if not identity.is_admin:
            raise HTTPException(status_code=403, detail="仅管理员账号可以访问")
        return await call(service().store.media_usage)

    @router.post("/api/shared/sweep")
    async def sweep(request: Request):
        identity = request_identity(request)
        if not identity.is_admin:
            raise HTTPException(status_code=403, detail="仅管理员账号可以访问")
        return await call(service().sweep)

    # ---- 共享媒体文件 ----
    @router.get("/shared-media/{name}")
    def shared_media(name: str, request: Request):
        svc = service()
        path = svc.media.file_from_url("/shared-media/" + name)
        if path is None:
            raise HTTPException(status_code=404, detail="共享资源不存在")
        try:
            info = path.stat()
        except OSError as exc:
            raise HTTPException(status_code=404, detail="共享资源不存在") from exc
        etag = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
        headers = {"Cache-Control": SHARED_MEDIA_CACHE_CONTROL, "X-Content-Type-Options": "nosniff", "ETag": etag}
        candidates = [item.strip().removeprefix("W/") for item in request.headers.get("if-none-match", "").split(",") if item.strip()]
        if etag in candidates or "*" in candidates:
            return Response(status_code=304, headers=headers)
        return FileResponse(
            str(path), media_type=mimetypes.guess_type(path.name)[0] or "application/octet-stream",
            headers=headers, stat_result=info)

    return router
