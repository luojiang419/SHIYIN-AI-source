from __future__ import annotations

import asyncio
import json
import uuid
from pathlib import Path

from fastapi import HTTPException
from pydantic import Field

from ..account_storage import current_account_id
from ..accounts import now_ms
from .jobs import PermanentJobError
from .media import PREFIX, MediaBlob
from .style_schema import CompiledStyle, Labels, ReferenceImage, Structured, StyleAnalysis, StyleRef


SCHEMA = "style_analysis.v1"


class StyleDraft(Structured):
    name: str = Field(min_length=1, max_length=80)
    category: str = Field(default="", max_length=80)
    tags: Labels = Field(default_factory=list)
    source_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    analysis: StyleAnalysis | None = None
    compiled: CompiledStyle = Field(default_factory=CompiledStyle)
    cover: ReferenceImage | None = None
    disclose_prompt: bool = False
    model: str = Field(default="", max_length=200)


def style_image_url(reference: dict) -> str:
    return f"{PREFIX}{reference['sha']}.{reference['ext']}"


def render_strength(analysis: StyleAnalysis, references: list[dict]) -> CompiledStyle:
    art = analysis.artistic
    recommended = analysis.generation.recommended
    lighting = "，".join(value for value in (art.lighting.type, art.lighting.direction, art.lighting.quality) if value)
    palette = "、".join(color.hex for color in art.color.palette)
    light = "；".join(value for value in (lighting, f"主色参考 {palette}" if palette else "",
                                       art.color.temperature, art.color.saturation) if value)
    params = {"aspect_ratio": recommended.aspect_ratios[0]} if recommended.aspect_ratios else {}
    if recommended.quality:
        params["quality"] = recommended.quality
    return CompiledStyle(
        positive=analysis.generation.positive_core, negative=analysis.generation.negative,
        keywords=analysis.generation.keywords, params=params,
        strength_levels={"light": light},
        reference_images=[ReferenceImage(sha=item["sha"], ext=item["ext"]) for item in references],
    )


class StyleLibrary:
    def __init__(self, store, media, analysis, *, model_traits) -> None:
        self.store = store
        self.media = media
        self.analysis = analysis
        self.brand = media.config.brand_id
        self.model_traits = model_traits

    def create_source(self, title: str, prompt: str, note: str, blobs: list[MediaBlob], account_id: str) -> dict:
        if not title.strip():
            raise HTTPException(400, "请填写风格来源名称")
        if not blobs and not prompt.strip():
            raise HTTPException(400, "请上传参考图片或填写提示词")
        if len(blobs) > 12:
            raise HTTPException(400, "每个风格来源最多 12 张图片")
        source_id = uuid.uuid4().hex
        references = [{"sha": item.sha, "ext": item.ext, "width": item.width, "height": item.height}
                      for item in blobs]
        with self.store.write() as db:
            db.execute("INSERT INTO style_sources VALUES(?,?,?,?,?,?,?,?)",
                       (source_id, self.brand, title.strip(), json.dumps(references), prompt.strip(), note.strip(),
                        account_id, now_ms()))
            for item in blobs:
                self.media.add_reference(db, f"style-source:{source_id}", item, account_id, "admin")
        return self.source(source_id)

    def source(self, source_id: str) -> dict:
        with self.store.read() as db:
            row = db.execute("SELECT * FROM style_sources WHERE brand_id=? AND id=?", (self.brand, source_id)).fetchone()
        if not row:
            raise HTTPException(404, "风格来源不存在")
        source = dict(row)
        source["media"] = json.loads(source.pop("media_json"))
        return source

    def analyze_job(self, ctx, payload: dict) -> dict:
        source = self.source(payload["source_id"])
        videos = source["media"]
        user = f"风格原始提示词：\n{source['prompt_text']}\n\n管理员备注：\n{source['note']}"
        model = payload.get("model", "")
        async def run():
            if len(videos) > 4:
                parts = []
                for index in range(0, len(videos), 4):
                    ctx.progress(index / (len(videos) + 1), "正在分组解析参考图片")
                    value = await self.analysis.run(SCHEMA, StyleAnalysis, user=user, media=videos[index:index+4],
                                                    model_override=model)
                    parts.append(value["analysis"])
                ctx.progress(.85, "正在汇总共有风格")
                result = await self.analysis.run(
                    SCHEMA, StyleAnalysis,
                    user=user + "\n\n分组解析结果：\n" + json.dumps(parts, ensure_ascii=False),
                    model_override=model,
                )
            else:
                result = await self.analysis.run(SCHEMA, StyleAnalysis, user=user, media=videos, model_override=model)
            if not videos:
                result["analysis"]["consistency"]["confidence"] = min(.35, result["analysis"]["consistency"]["confidence"])
            return result
        result = asyncio.run(run())
        analysis = StyleAnalysis.model_validate(result["analysis"])
        draft = StyleDraft(
            name=source["title"], source_id=source["id"], tags=analysis.style.tags, analysis=analysis,
            compiled=render_strength(analysis, videos),
            cover=ReferenceImage(sha=videos[0]["sha"], ext=videos[0]["ext"]) if videos else None,
            model=result["model"],
        )
        ctx.check_cancelled()
        template = self.save_draft(draft, ctx.account_id or "admin", template_id=payload.get("template_id"))
        return {"template_id": template["id"], "model": result["model"]}

    def _template(self, db, template_id: str):
        row = db.execute("SELECT * FROM style_templates WHERE brand_id=? AND id=?", (self.brand, template_id)).fetchone()
        if not row:
            raise HTTPException(404, "风格模板不存在")
        return row

    def save_draft(self, draft: StyleDraft, actor: str, template_id: str | None = None) -> dict:
        if draft.source_id:
            self.source(draft.source_id)
        timestamp = now_ms()
        body = draft.model_dump_json()
        with self.store.write() as db:
            if template_id:
                self._template(db, template_id)
                db.execute("UPDATE style_templates SET draft_json=?,updated_at=? WHERE id=?", (body, timestamp, template_id))
            else:
                template_id = uuid.uuid4().hex
                db.execute(
                    "INSERT INTO style_templates(id,brand_id,name,category,tags_json,status,source_id,draft_json,created_by,"
                    "created_at,updated_at) VALUES(?,?,?,?,?,'draft',?,?,?,?,?)",
                    (template_id, self.brand, draft.name, draft.category, json.dumps(draft.tags), draft.source_id,
                     body, actor, timestamp, timestamp),
                )
        return self.admin_template(template_id)

    def admin_template(self, template_id: str) -> dict:
        with self.store.read() as db:
            row = self._template(db, template_id)
        result = dict(row)
        result["draft"] = json.loads(result.pop("draft_json"))
        result["tags"] = json.loads(result.pop("tags_json"))
        return result

    def publish(self, template_id: str, actor: str, note: str = "") -> dict:
        with self.store.read() as db:
            saved = self._template(db, template_id)
            draft = StyleDraft.model_validate_json(saved["draft_json"])
        if draft.analysis is None or not (draft.compiled.positive or draft.compiled.keywords):
            raise HTTPException(400, "请先完成解析并填写风格提示词")
        refs = [item.model_dump() for item in draft.compiled.reference_images]
        cover = draft.cover.model_dump() if draft.cover else None
        all_refs = [*refs, *([cover] if cover else [])]
        for item in all_refs:
            if self.media.resolve(style_image_url(item), admin=True) is None:
                raise HTTPException(404, "风格引用的图片不存在")
        timestamp = now_ms()
        public = {"name": draft.name, "category": draft.category, "tags": draft.tags,
                  "summary": draft.analysis.summary, "cover_url": style_image_url(cover) if cover else "",
                  "disclose_prompt": draft.disclose_prompt}
        with self.store.write() as db:
            current = self._template(db, template_id)
            if current["draft_json"] != saved["draft_json"]:
                raise HTTPException(409, "草稿已更新，请重新加载后发布")
            version = current["current_version"] + 1
            db.execute(
                "INSERT INTO style_template_versions(template_id,brand_id,version,analysis_json,compiled_json,public_json,"
                "schema_version,prompt_version,model,published_by,published_at,change_note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (template_id, self.brand, version, draft.analysis.model_dump_json(), draft.compiled.model_dump_json(),
                 json.dumps(public, ensure_ascii=False), SCHEMA, SCHEMA, draft.model, actor, timestamp, note),
            )
            for item in all_refs:
                db.execute(
                    "INSERT OR IGNORE INTO platform_media_refs(brand_id,subject_id,sha,ext,account_id,visibility) "
                    "VALUES(?,?,?,?,?,'public')", (self.brand, f"style:{template_id}:{version}", item["sha"], item["ext"], actor),
                )
            db.execute("UPDATE style_templates SET name=?,category=?,tags_json=?,cover_sha=?,status='published',"
                       "current_version=?,updated_at=? WHERE brand_id=? AND id=?",
                       (draft.name, draft.category, json.dumps(draft.tags, ensure_ascii=False),
                        cover["sha"] if cover else None, version, timestamp, self.brand, template_id))
        return self.public_template(template_id)

    def archive(self, template_id: str) -> None:
        with self.store.write() as db:
            self._template(db, template_id)
            db.execute("UPDATE style_templates SET status='archived',updated_at=? WHERE id=?", (now_ms(), template_id))

    def _version(self, ref: StyleRef, *, permit_archived: bool = False):
        with self.store.read() as db:
            template = self._template(db, ref.template_id)
            if template["status"] != "published" and not (permit_archived and ref.version is not None):
                raise HTTPException(404, "风格未发布或已归档")
            version = ref.version or template["current_version"]
            row = db.execute("SELECT * FROM style_template_versions WHERE brand_id=? AND template_id=? AND version=?",
                             (self.brand, ref.template_id, version)).fetchone()
        if not row:
            raise HTTPException(404, "风格版本不存在")
        return row

    def public_template(self, template_id: str) -> dict:
        ref = StyleRef(template_id=template_id)
        version = self._version(ref)
        public = json.loads(version["public_json"])
        analysis = json.loads(version["analysis_json"])
        compiled = json.loads(version["compiled_json"])
        if not public["disclose_prompt"]:
            for key in ("positive_core", "keywords", "negative"):
                analysis["generation"].pop(key, None)
        public.update(id=template_id, version=version["version"], analysis=analysis,
                      references=[{**item, "url": style_image_url(item)} for item in compiled["reference_images"]])
        if public["disclose_prompt"]:
            public["compiled"] = compiled
        return public

    def catalog(self, *, category="", query="", cursor="", limit=60) -> dict:
        with self.store.read() as db:
            cursor_key = (-1, "")
            if cursor:
                key = self._template(db, cursor)
                cursor_key = (key["sort"], key["id"])
            rows = db.execute(
                "SELECT t.id,t.use_count,v.version,v.public_json FROM style_templates t "
                "JOIN style_template_versions v ON v.template_id=t.id AND v.version=t.current_version "
                "WHERE t.brand_id=? AND t.status='published' AND (?='' OR t.category=?) "
                "AND (?='' OR instr(lower(t.name),lower(?))>0 OR instr(lower(t.tags_json),lower(?))>0) "
                "AND (t.sort,t.id)>(?,?) ORDER BY t.sort,t.id LIMIT ?",
                (self.brand, category, category, query, query, query, *cursor_key, limit + 1),
            ).fetchall()
        return {"items": [{**json.loads(row["public_json"]), "id": row["id"], "version": row["version"],
                           "use_count": row["use_count"]} for row in rows[:limit]],
                "next_cursor": rows[limit - 1]["id"] if len(rows)>limit else None}

    def admin_catalog(self, status: str = "") -> list[dict]:
        with self.store.read() as db:
            rows = db.execute(
                "SELECT id,status,current_version,updated_at,use_count,draft_json FROM style_templates "
                "WHERE brand_id=? AND (?='' OR status=?) ORDER BY updated_at DESC LIMIT 200",
                (self.brand, status, status),
            ).fetchall()
        return [{**{key: row[key] for key in row.keys() if key != "draft_json"},
                 "name": json.loads(row["draft_json"])["name"]} for row in rows]

    def versions(self, template_id: str) -> list[dict]:
        with self.store.read() as db:
            self._template(db, template_id)
            rows = db.execute("SELECT * FROM style_template_versions WHERE brand_id=? AND template_id=? ORDER BY version DESC",
                              (self.brand, template_id)).fetchall()
        return [dict(row) for row in rows]

    def apply(self, ref: StyleRef, prompt: str, operation: str, model: str, refs: list[dict],
              *, surface="online", permit_archived=False, reference_limit: int | None = None) -> dict:
        row = self._version(ref, permit_archived=permit_archived)
        compiled = CompiledStyle.model_validate_json(row["compiled_json"])
        scope = compiled.scope
        if (scope.surfaces and surface not in scope.surfaces) or (scope.operations and operation not in scope.operations):
            raise HTTPException(400, "所选风格不适用于当前创作模式")
        keywords, max_refs = self.model_traits(model)
        if reference_limit is not None:
            max_refs = min(max_refs, reference_limit)
        constrained = operation in {"batch_outfit", "try_on", "pose_transfer"}
        strength = "light" if constrained else ref.strength
        section = compiled.strength_levels.get(strength, "")
        if not section and strength != "light":
            section = compiled.positive
        if keywords and strength != "light" and compiled.keywords:
            section = ", ".join(f"({item.text}:{item.weight:g})" for item in compiled.keywords)
        section = section.replace("{subject}", prompt)
        notes = []
        references = list(refs)
        if strength == "strong":
            existing = {item.get("url") for item in refs}
            extra = [item.model_dump() for item in compiled.reference_images if style_image_url(item.model_dump()) not in existing]
            remaining = max(0, max_refs - len(references))
            references += [{"url": style_image_url(item), "kind": "image", "role": "style",
                            "instruction": item["usage"]} for item in extra[:remaining]]
            if len(extra)>remaining:
                notes.append("模型参考图数量有限，已略过部分风格参考图")
        if constrained:
            notes.append("该模式仅应用色调与光线，保留服装、主体和姿态约束")
        combined = "\n\n".join(part for part in (prompt, "品牌风格：" + section if section else "") if part)
        return {"prompt": combined, "negative": compiled.negative if strength != "light" else "",
                "params": compiled.params, "refs": references, "notes": notes,
                "style_ref": {"template_id": ref.template_id, "version": row["version"], "strength": ref.strength},
                "disclose_prompt": json.loads(row["public_json"])["disclose_prompt"]}

    def record_use(self, style_ref: dict, work_ref: str, surface: str) -> None:
        with self.store.write() as db:
            inserted = db.execute(
                "INSERT OR IGNORE INTO style_usage(brand_id,template_id,version,account_id,work_ref,surface,created_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (self.brand, style_ref["template_id"], style_ref["version"], current_account_id(), work_ref, surface, now_ms()),
            ).rowcount
            if inserted:
                db.execute("UPDATE style_templates SET use_count=use_count+1 WHERE brand_id=? AND id=?",
                           (self.brand, style_ref["template_id"]))
