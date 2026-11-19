from __future__ import annotations

import json
import uuid
from typing import Literal

from fastapi import HTTPException
from pydantic import Field, model_validator

from ..accounts import now_ms
from ..image_generation_metadata import read as read_generation
from .media import PREFIX
from .style_schema import Labels, Structured, StyleRef
from .styles import style_image_url


DEFAULT_VISIBILITY={"assessment":True,"audience":True,"consumer":True,"metrics_index":True,
                    "metrics_absolute":False,"style":True}
VisibilityKey=Literal["assessment","audience","consumer","metrics_index","metrics_absolute","style"]


class ShowcaseDraft(Structured):
    assessment_id: str | None = Field(default=None,max_length=80)
    case_id: str | None = Field(default=None,max_length=80)
    launch_result_id: str | None = Field(default=None,max_length=80)
    title: str = Field(default="",max_length=120)
    highlight: str = Field(default="",max_length=500)
    tags: Labels = Field(default_factory=list)
    metrics_public: dict[str,str] = Field(default_factory=dict,max_length=12)
    sales_index: float | None = Field(default=None,ge=0,le=100)
    visibility: dict[VisibilityKey,bool] = Field(default_factory=dict)
    show_prompt: bool = True
    pinned: bool = False
    status: Literal["published","hidden"] = "published"

    @model_validator(mode="after")
    def has_source(self):
        if not (self.assessment_id or self.case_id or self.launch_result_id):
            raise ValueError("请指定评估报告、案例或投放记录")
        if self.metrics_public:
            for key,value in self.metrics_public.items():
                if not 1<=len(key)<=40 or not 1<=len(value)<=90:
                    raise ValueError("公开指标的名称或显示值长度超出限制")
        return self


class Showcase:
    def __init__(self,runtime) -> None:
        self.runtime=runtime
        self.store=runtime.store
        self.brand=runtime.config.brand_id

    def _row(self,identity:str):
        with self.store.read() as db:
            row=db.execute("SELECT * FROM showcase_entries WHERE brand_id=? AND id=?",(self.brand,identity)).fetchone()
        if not row:
            raise HTTPException(404,"爆款展示条目不存在")
        return row

    def collect(self,payload:ShowcaseDraft) -> dict:
        feedback=self.runtime.feedback.get(payload.launch_result_id) if payload.launch_result_id else None
        case=self.runtime.viral.case(payload.case_id) if payload.case_id else None
        report_id=payload.assessment_id or (feedback or {}).get("assessment_id")
        report=self.runtime.assessments._load(report_id) if report_id else None
        author_id=report["account_id"] if report else None
        work_id=report["work_id"] if report else None
        if report and report["status"]!="succeeded":
            raise HTTPException(409,"待展示作品需要已完成的评估")
        if feedback and report and feedback["assessment_id"]!=report["id"]:
            raise HTTPException(400,"评估报告与投放记录不匹配")
        if case and feedback and feedback.get("case_id") and feedback["case_id"]!=case["id"]:
            raise HTTPException(400,"案例与投放记录不匹配")
        if report:
            media=[{"sha":report["media_sha"],"ext":report["media_ext"]}]
            context=json.loads(report["context_json"])
            style=json.loads(report["style_ref"]) if report["style_ref"] else None
        elif case:
            media=case["media"]
            context=case
            style=None
        else:
            raise HTTPException(404,"没有可用的展示来源")
        for image in media:
            if not self.runtime.media.resolve(style_image_url(image),admin=True):
                raise HTTPException(404,"需要展示的图片不存在")
        account=self.runtime.accounts.account_by_id(author_id) if author_id else None
        evidence=(feedback or case or {})
        metrics=evidence.get("metrics") or {}
        display={
            "assessment":{
                "overall":report["overall"],"grade":report["grade"],"confidence":report["confidence"],
                "dimensions":json.loads(report["dimensions_json"]) if report["dimensions_json"] else {},
                "suggestions":json.loads(report["suggestions_json"]) if report["suggestions_json"] else [],
                "model_id":report["model_id"],"model_version":report["model_version"],"finished_at":report["finished_at"],
                "status":"succeeded","notice":"作品潜力预评估，实际表现以投放数据为准",
            } if report else None,
            "audience":evidence.get("audience") or {},
            "consumer":evidence.get("consumer") or {},
            "metrics_absolute":{key:value for key,value in metrics.items() if key in {"sales","gmv","roi"}},
            "period_start":evidence.get("period_start"),"period_end":evidence.get("period_end"),
        }
        if style:
            try:
                version=self.runtime.styles._version(StyleRef.model_validate(style),permit_archived=True)
                metadata=json.loads(version["public_json"])
                display["style"]={"name":metadata["name"],"cover_url":metadata.get("cover_url",""),**style}
            except HTTPException:
                pass
        generation={}
        primary=self.runtime.media.resolve(style_image_url(media[0]),admin=True)
        snapshot=read_generation(primary) if primary else None
        if snapshot:
            run=snapshot.get("run") or {}
            settings=snapshot.get("parameters") or {}
            generation={key:settings[key] for key in ("model","size","quality","n","resolution","aspect_ratio") if key in settings}
            generation.update(prompt=snapshot.get("original_prompt") or "",effective_prompt=run.get("prompt") or "",
                              reference_count=len(run.get("refs") or []))
        sales_index=payload.sales_index
        linked_case=case or (self.runtime.viral.case(feedback["case_id"]) if feedback and feedback.get("case_id") else None)
        if sales_index is None and linked_case and linked_case["sales_percentile"] is not None:
            sales_index=round(linked_case["sales_percentile"]*100,1)
        return {
            "source":"platform_work" if report else "viral_case","account_id":author_id,"work_id":work_id,
            "case_id":payload.case_id or (feedback or {}).get("case_id"),"assessment_id":report_id,
            "launch_result_id":payload.launch_result_id,"media_json":json.dumps(media,ensure_ascii=False),
            "title":payload.title or (case or {}).get("title") or "爆款作品",
            "category":evidence.get("category") or context.get("category") or "",
            "channel":evidence.get("channel") or context.get("channel") or "",
            "style_ref":json.dumps(style),"tags_json":json.dumps(payload.tags,ensure_ascii=False),
            "author_display":(account["display_name"] or account["account"]) if account else "",
            "highlight":payload.highlight,"metrics_public_json":json.dumps(payload.metrics_public,ensure_ascii=False),
            "visibility_json":json.dumps(payload.visibility),"generation_json":json.dumps(generation,ensure_ascii=False),
            "display_json":json.dumps(display,ensure_ascii=False),"grade":report["grade"] if report else None,
            "score":report["overall"] if report else None,"sales_index":sales_index,
            "show_prompt":int(payload.show_prompt),"pinned":int(payload.pinned),"status":payload.status,
        }

    def save(self,payload:ShowcaseDraft,actor:str,identity:str="") -> dict:
        old=self._row(identity) if identity else None
        values=self.collect(payload)
        now=now_ms()
        if not identity:
            identity=uuid.uuid4().hex
        with self.store.write() as db:
            if old:
                parts=",".join(key+"=?" for key in values)
                db.execute("UPDATE showcase_entries SET "+parts+",updated_at=? WHERE brand_id=? AND id=?",
                           (*values.values(),now,self.brand,identity))
            else:
                values.update(id=identity,brand_id=self.brand,created_by=actor,created_at=now,updated_at=now)
                db.execute(f"INSERT INTO showcase_entries({','.join(values)}) VALUES({','.join('?' for _ in values)})",
                           tuple(values.values()))
            db.execute("DELETE FROM platform_media_refs WHERE brand_id=? AND subject_id=?",(self.brand,f"showcase:{identity}"))
            for item in json.loads(values["media_json"]):
                db.execute("INSERT OR IGNORE INTO platform_media_refs(brand_id,subject_id,sha,ext,account_id,visibility) VALUES(?,?,?,?,?,?)",
                           (self.brand,f"showcase:{identity}",item["sha"],item["ext"],actor,
                            "public" if payload.status=="published" else "admin"))
            if (not old or old["status"]!="published") and payload.status=="published" and values["account_id"]:
                db.execute("INSERT INTO notifications(brand_id,account_id,kind,title,body,link,created_at) VALUES(?,?,?,?,?,?,?)",
                           (self.brand,values["account_id"],"showcase_publish","作品入选爆款展示",
                            "你的作品已加入爆款展示","/static/showcase.html",now))
        return self.admin(identity)

    def project(self,row,*,detailed:bool) -> dict:
        settings={**DEFAULT_VISIBILITY,**self.runtime.config.showcase_visibility,**json.loads(row["visibility_json"])}
        media=json.loads(row["media_json"])
        result={key:row[key] for key in ("id","title","category","channel","created_at","highlight","pinned")}
        account=self.runtime.accounts.account_by_id(row["account_id"]) if row["account_id"] else None
        result["author"]=(account["display_name"] or account["account"]) if account and not account["deleted_at"] else (
            "已注销用户" if row["account_id"] else row["author_display"] or "")
        result["media"]=[{"url":style_image_url(item)} for item in media]
        result["tags"]=json.loads(row["tags_json"])
        display=json.loads(row["display_json"])
        if settings["assessment"]:
            result.update(grade=row["grade"],score=row["score"])
        if settings["metrics_index"]:
            result.update(sales_index=row["sales_index"],metrics_public=json.loads(row["metrics_public_json"]))
        if not detailed:
            return result
        for key in ("assessment","audience","consumer","metrics_absolute","style"):
            if settings[key] and display.get(key):
                result[key]=display[key]
        for key in ("period_start","period_end"):
            if display.get(key):
                result[key]=display[key]
        if row["show_prompt"]:
            result["generation"]=json.loads(row["generation_json"])
        return result

    def detail(self,identity:str) -> dict:
        row=self._row(identity)
        if row["status"]!="published":
            raise HTTPException(404,"爆款展示条目不存在")
        return self.project(row,detailed=True)

    def admin(self,identity:str) -> dict:
        row=self._row(identity)
        return {**dict(row),"public":self.project(row,detailed=True)}

    def listing(self,*,category="",channel="",style="",grade="",query="",sort="latest",cursor="",limit=30,admin=False) -> dict:
        visibility={**DEFAULT_VISIBILITY,**self.runtime.config.showcase_visibility}
        def visible(key):
            return "1" if admin else f"coalesce(json_extract(s.visibility_json,'$.{key}'),{int(visibility[key])})"
        orders={"sales":f"CASE WHEN {visible('metrics_index')} THEN sales_index END DESC,created_at DESC,id DESC",
                "score":f"CASE WHEN {visible('assessment')} THEN score END DESC,created_at DESC,id DESC",
                "likes":"like_count DESC,created_at DESC,id DESC"}
        order=orders.get(sort,"sort,created_at DESC,id DESC")
        with self.store.read() as db:
            rows=db.execute("SELECT s.* FROM showcase_entries s WHERE s.brand_id=? AND (? OR s.status='published') "
                            "AND (?='' OR s.category=?) AND (?='' OR s.channel=?) "
                            f"AND (?='' OR ({visible('assessment')} AND s.grade=?)) "
                            f"AND (?='' OR ({visible('style')} AND json_extract(s.style_ref,'$.template_id')=?)) "
                            f"ORDER BY pinned DESC,{order}",
                            (self.brand,admin,category,category,channel,channel,grade,grade,style,style)).fetchall()
        items=[]
        started=not cursor
        for row in rows:
            if not started:
                started=row["id"]==cursor
                continue
            projected=self.project(row,detailed=False)
            if query and query.casefold() not in " ".join([projected["title"],projected["author"],*projected["tags"]]).casefold():
                continue
            items.append({**projected,"status":row["status"],"use_style_count":row["use_style_count"]} if admin else projected)
            if len(items)>limit:
                break
        return {"items":items[:limit],"next_cursor":items[limit-1]["id"] if len(items)>limit else None}

    def remove(self,identity:str,*,hide=False) -> None:
        self._row(identity)
        with self.store.write() as db:
            db.execute("DELETE FROM platform_media_refs WHERE brand_id=? AND subject_id=?",(self.brand,f"showcase:{identity}"))
            if hide:
                db.execute("UPDATE showcase_entries SET status='hidden',updated_at=? WHERE brand_id=? AND id=?",
                           (now_ms(),self.brand,identity))
            else:
                db.execute("DELETE FROM showcase_entries WHERE brand_id=? AND id=?",(self.brand,identity))

    def reorder(self,identities:list[str]) -> None:
        with self.store.write() as db:
            for index,identity in enumerate(dict.fromkeys(identities)):
                db.execute("UPDATE showcase_entries SET sort=? WHERE brand_id=? AND id=?",(index,self.brand,identity))

    def use_style(self,identity:str) -> dict:
        entry=self.detail(identity)
        if not entry.get("style"):
            raise HTTPException(404,"此作品没有公开风格")
        style=entry["style"]
        selected=self.runtime.styles.public_template(style["template_id"])
        with self.store.write() as db:
            db.execute("UPDATE showcase_entries SET use_style_count=use_style_count+1 WHERE brand_id=? AND id=? AND status='published'",
                       (self.brand,identity))
        return {**style,"name":selected["name"],"cover_url":selected["cover_url"]}
