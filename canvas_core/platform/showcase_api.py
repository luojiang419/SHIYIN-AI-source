from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request
from pydantic import Field

from .showcase import ShowcaseDraft
from .style_schema import Structured


ADMIN="/api/admin/platform/showcase"
PUBLIC="/api/platform/showcase"


class ShowcaseOrder(Structured):
    ids: list[str] = Field(min_length=1,max_length=200)


def include_showcase_routes(router:APIRouter,deps,live_platform) -> None:
    def public(request:Request):
        deps.identity(request)
        return live_platform().showcase

    def admin(request:Request):
        deps.require_admin(request)
        return live_platform().showcase

    @router.get(PUBLIC)
    def listing(request:Request,category:str="",channel:str="",style:str="",grade:str="",q:str="",cursor:str="",
                sort:Literal["latest","sales","score","likes"]="latest",limit:Annotated[int,Query(ge=1,le=100)]=30):
        return public(request).listing(category=category[:120],channel=channel[:120],style=style[:80],
                                       grade=grade[:6],query=q[:120],cursor=cursor[:80],limit=limit,sort=sort)

    @router.get(PUBLIC+"/{entry_id}")
    def detail(entry_id:str,request:Request):
        return {"entry":public(request).detail(entry_id)}

    @router.post(PUBLIC+"/{entry_id}/use-style")
    def use_style(entry_id:str,request:Request):
        return {"style":public(request).use_style(entry_id)}

    @router.get(ADMIN)
    def list_admin(request:Request,cursor:str="",limit:Annotated[int,Query(ge=1,le=100)]=40):
        return admin(request).listing(admin=True,cursor=cursor[:80],limit=limit)

    @router.post(ADMIN,status_code=201)
    def create(payload:ShowcaseDraft,request:Request):
        actor=deps.require_admin(request)
        return {"entry":live_platform().showcase.save(payload,actor.account_id)}

    @router.get(ADMIN+"/{entry_id}")
    def read_admin(entry_id:str,request:Request):
        return {"entry":admin(request).admin(entry_id)}

    @router.put(ADMIN+"/{entry_id}")
    def update(entry_id:str,payload:ShowcaseDraft,request:Request):
        actor=deps.require_admin(request)
        return {"entry":live_platform().showcase.save(payload,actor.account_id,entry_id)}

    @router.get(ADMIN+"/{entry_id}/preview")
    def preview(entry_id:str,request:Request):
        return {"entry":admin(request).admin(entry_id)["public"]}

    @router.post(ADMIN+"/{entry_id}/hide")
    def hide(entry_id:str,request:Request):
        admin(request).remove(entry_id,hide=True)
        return {"ok":True}

    @router.delete(ADMIN+"/{entry_id}")
    def remove(entry_id:str,request:Request):
        admin(request).remove(entry_id)
        return {"ok":True}

    @router.post(ADMIN+"/reorder")
    def reorder(payload:ShowcaseOrder,request:Request):
        admin(request).reorder(payload.ids)
        return {"ok":True}
