"""共享图库的控制面。推理请求由浏览器发往管理员登记的资源。"""
import json
import os
import time
import uuid
from threading import RLock
from typing import Annotated, Literal
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from fastapi import File, HTTPException, Request, UploadFile
from pydantic import Field, field_validator, model_validator

from .style_schema import Structured, StyleRef


class Resource(Structured):
    name: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=200)
    endpoint: str = Field(max_length=2000)
    mode: Literal["openai", "ticket"] = "openai"
    provider_id: str = Field(default='', max_length=100)

    @model_validator(mode='after')
    def trusted_provider(self):
        if self.provider_id and self.mode != 'ticket':
            raise ValueError('绑定平台凭据的资源须使用加密票据节点')
        return self

    @field_validator("endpoint")
    @classmethod
    def valid_address(cls, value):
        parsed = urlsplit(value)
        if parsed.scheme not in ("https", "http") or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or "\\" in value:
            raise ValueError("请输入无凭据的 HTTP(S) 接口地址")
        return value.rstrip("/")


class MaterialSettings(Structured):
    gallery_origin: str = ""
    gallery_admin_origin: str = ""
    vision_base: str = ""
    vision_model: str = Field(default="", max_length=200)
    resources: list[Resource] = Field(default_factory=list, max_length=32)

    @field_validator("gallery_origin", "gallery_admin_origin", "vision_base")
    @classmethod
    def address(cls, value, info):
        if not value:
            return ""
        value = Resource.valid_address(value)
        if info.field_name.startswith('gallery_') and urlsplit(value).path:
            raise ValueError("图库地址只填写协议、主机和端口")
        return value

    @model_validator(mode="after")
    def check_settings(self):
        if len({item.name for item in self.resources}) != len(self.resources):
            raise ValueError("资源名称必须唯一")
        if bool(self.vision_model) != bool(self.vision_base):
            raise ValueError("本地视觉接口和模型需同时填写")
        return self


class MaterialPlan(Structured):
    prompt: str = Field(default="", max_length=12000)
    resource: str = Field(default="", max_length=80)
    style: StyleRef | None = None
    category_id: str = Field(min_length=1, max_length=80)
    import_only: bool = False


def material_settings(platform):
    with platform.store.read() as db:
        row = db.execute("SELECT data FROM material_settings WHERE brand_id=?", (platform.config.brand_id,)).fetchone()
    if row:
        return MaterialSettings.model_validate_json(row[0])
    return MaterialSettings(vision_base=os.getenv("MATERIAL_VISION_BASE",""), vision_model=os.getenv("MATERIAL_VISION_MODEL",""))


def include_material_routes(router, deps, live_platform):
    lock = RLock()

    @router.put("/api/admin/platform/material-settings")
    def save_settings(payload: MaterialSettings, request: Request):
        deps.require_admin(request)
        platform = live_platform()
        with platform.store.write() as db:
            db.execute("INSERT OR REPLACE INTO material_settings VALUES(?,?)", (platform.config.brand_id, payload.model_dump_json()))
        return payload

    @router.get("/api/admin/platform/material-settings")
    def admin_settings(request: Request):
        deps.require_admin(request)
        return material_settings(live_platform())

    @router.get("/api/platform/material-studio")
    def catalog(request: Request):
        deps.identity(request)
        platform = live_platform()
        settings = material_settings(platform)
        return {"gallery_origin": settings.gallery_origin, "gallery_admin_origin": settings.gallery_admin_origin, "resources": [item.name for item in settings.resources],
                "categories": platform.assets.categories()}

    @router.post("/api/platform/material-runs", status_code=201)
    def prepare(payload: MaterialPlan, request: Request):
        actor = deps.identity(request)
        platform = live_platform()
        if not any(cat["id"] == payload.category_id for cat in platform.assets.categories()):
            raise HTTPException(400, "请选择有效的审核分类")
        run_id = uuid.uuid4().hex
        plan, style, model = {}, None, "图库导入"
        if not payload.import_only:
            resource = next((r for r in material_settings(platform).resources if r.name == payload.resource), None)
            if not resource or not payload.prompt.strip():
                raise HTTPException(400, "请选择已开放的生成资源并输入主题")
            model = resource.model
            prompt = payload.prompt.strip()
            refs = []
            if payload.style:
                applied = platform.styles.apply(payload.style, prompt, "generate", model, [], reference_limit=4)
                if not actor.is_admin and not applied["disclose_prompt"] and resource.mode == "openai":
                    raise HTTPException(400, "该风格使用私有提示词，请选择支持加密任务票据的资源")
                prompt = applied["prompt"] + ("\n避免：" + applied["negative"] if applied["negative"] else "")
                style = applied["style_ref"]
                refs = [entry["url"] for entry in applied["refs"]]
            body = {"prompt": prompt, "model": model, "n": 1}
            if resource.mode == "ticket":
                key = os.environ.get("MATERIAL_TICKET_KEY", "")
                try:
                    cipher = Fernet(key.encode())
                except (ValueError, TypeError):
                    raise HTTPException(503, "平台尚未配置有效的 MATERIAL_TICKET_KEY")
                claim = {"id": run_id, "endpoint": resource.endpoint, "body": body}
                if resource.provider_id:
                    claim["upstream"] = deps.material_provider(resource.provider_id, model)
                body = {"ticket": cipher.encrypt(json.dumps(claim).encode()).decode()}
            plan = {"endpoint": resource.endpoint, "mode": resource.mode, "body": body, "references": refs}
        with platform.store.write() as db:
            usage = None if payload.import_only else platform.usage.reserve("image", payload.resource, model, ref=run_id, connection=db)
            db.execute("""INSERT INTO material_runs(id,brand_id,account_id,prompt,model,style_json,category_id,created_at,usage_id)
                VALUES(?,?,?,?,?,?,?,?,?)""", (run_id, platform.config.brand_id, actor.account_id, payload.prompt,
                model, json.dumps(style), payload.category_id, int(time.time()), usage))
        return {"id": run_id, **plan}

    @router.get("/api/admin/platform/material-runs")
    def monitor(request: Request):
        deps.require_admin(request)
        platform = live_platform()
        with platform.store.read() as db:
            rows = db.execute("""SELECT r.id,r.account_id,r.model,r.created_at,r.result_json IS NOT NULL AS returned,
                a.status AS review_status FROM material_runs r LEFT JOIN asset_items a
                ON a.id=json_extract(r.result_json,'$.review_id') WHERE r.brand_id=?
                ORDER BY r.created_at DESC,r.rowid DESC LIMIT 60""", (platform.config.brand_id,)).fetchall()
        owners = {}
        for account_id in {r["account_id"] for r in rows}:
            account = platform.accounts.account_by_id(account_id) or {}
            owners[account_id] = account.get("display_name") or account.get("account") or account_id
        return {"items":[dict(r, owner=owners[r["account_id"]]) for r in rows]}

    @router.get("/api/platform/material-runs")
    def recent(request: Request):
        actor = deps.identity(request)
        platform = live_platform()
        with platform.store.read() as db:
            rows = db.execute("""SELECT r.result_json,a.status,a.review_note FROM material_runs r
                LEFT JOIN asset_items a ON a.id=json_extract(r.result_json,'$.review_id')
                WHERE r.brand_id=? AND r.account_id=? AND r.result_json IS NOT NULL ORDER BY r.created_at DESC,r.rowid DESC LIMIT 80""",
                (platform.config.brand_id, actor.account_id)).fetchall()
        return {"items": [dict(json.loads(row["result_json"]), review_status=row["status"],
                               review_note=row["review_note"] or "") for row in rows]}

    @router.post("/api/platform/material-runs/{run_id}/result")
    def complete(run_id: str, request: Request, file: Annotated[UploadFile, File()]):
        actor = deps.identity(request)
        platform = live_platform()
        with platform.store.read() as db:
            row = db.execute("SELECT * FROM material_runs WHERE id=? AND brand_id=? AND account_id=?", (run_id, platform.config.brand_id, actor.account_id)).fetchone()
        if not row:
            raise HTTPException(404, "任务不存在")
        if row["result_json"]:
            return json.loads(row["result_json"])
        blob, name = platform.assets.prepare(file.file, row["prompt"][:80] or "图库作品", file.content_type or "")
        with lock:
            with platform.store.write() as db:
                existing = db.execute("SELECT media_sha,result_json FROM material_runs WHERE id=?", (run_id,)).fetchone()
                if existing["result_json"]:
                    return json.loads(existing["result_json"])
                if existing["media_sha"] and existing["media_sha"] != blob.sha:
                    raise HTTPException(409, "该任务已绑定另一张图片")
                db.execute("UPDATE material_runs SET media_sha=? WHERE id=?", (blob.sha, run_id))
            asset = platform.assets.submit([(blob, name)], actor, row["category_id"], note="素材工作台 · "+run_id, submission_id=run_id)[0]
            result = deps.material_work(dict(row), blob)
            result.update(id=run_id, review_id=asset["id"])
            with platform.store.write() as db:
                if row['usage_id']:
                    db.execute("UPDATE usage_events SET status='succeeded' WHERE id=?", (row['usage_id'],))
                db.execute("UPDATE material_runs SET result_json=? WHERE id=?", (json.dumps(result), run_id))
            return result
