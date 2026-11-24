from __future__ import annotations

import asyncio
import json
import sqlite3
import unicodedata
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


class StyleBrand(Structured):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=1000)


    copy_rules: str = Field(default='', max_length=4000)
    tone: str = Field(default='', max_length=2000)
    story: str = Field(default='', max_length=8000)
    visual_direction: str = Field(default='', max_length=4000)


BRAND_FIELDS = ('copy_rules', 'tone', 'story', 'visual_direction')


class StyleDraft(Structured):
    style_brand_id: str = Field(default="default", pattern=r"^(default|[a-f0-9]{32})$")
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
        reference_images=[ReferenceImage(sha=item["sha"], ext=item["ext"]) for item in references[:12]],
    )


class StyleLibrary:
    def __init__(self, store, media, analysis, *, model_traits) -> None:
        self.store = store
        self.media = media
        self.analysis = analysis
        self.brand = media.config.brand_id
        self.model_traits = model_traits

    def initialize_brands(self) -> None:
        with self.store.write() as db:
            db.execute("INSERT OR IGNORE INTO style_brands(brand_id,id,name,name_key,created_by,created_at,updated_at) "
                       "VALUES(?,'default','默认品牌','默认品牌','migration',0,0)", (self.brand,))

    def _style_brand(self, db, identity: str):
        row = db.execute("SELECT * FROM style_brands WHERE brand_id=? AND id=?", (self.brand, identity)).fetchone()
        if row is None:
            raise HTTPException(404, "品牌不存在")
        return row

    def style_brand(self, identity: str) -> dict:
        with self.store.read() as db:
            return dict(self._style_brand(db, identity))

    def brand_for_reference(self, ref: dict | None) -> str:
        if not ref or not ref.get("template_id"):
            return ""
        with self.store.read() as db:
            row = db.execute("SELECT style_brand_id FROM style_templates WHERE brand_id=? AND id=?",
                             (self.brand, ref["template_id"])).fetchone()
        return row[0] if row else ""

    def brands(self, *, public: bool = False) -> list[dict]:
        with self.store.read() as db:
            rows = db.execute(
                "SELECT b.id,b.name,b.description,b.copy_rules,b.tone,b.story,b.visual_direction,COUNT(t.id) AS style_count,"
                "COALESCE(SUM(t.status='published'),0) AS published_count FROM style_brands b "
                "LEFT JOIN style_templates t ON t.brand_id=b.brand_id AND t.style_brand_id=b.id "
                "WHERE b.brand_id=? GROUP BY b.brand_id,b.id ORDER BY b.created_at,b.id", (self.brand,),
            ).fetchall()
        if public:
            return [{key: row[key] for key in ('id', 'name', 'description', 'published_count')} |
                    {'style_count': row['published_count']} for row in rows if row['published_count']]
        return [dict(row) for row in rows]

    def save_brand(self, payload: StyleBrand, actor: str, identity: str | None = None) -> dict:
        timestamp = now_ms()
        key = " ".join(unicodedata.normalize("NFKC", payload.name).casefold().split())
        if not key:
            raise HTTPException(400, "请填写品牌名称")
        try:
            with self.store.write() as db:
                if identity is not None:
                    self._style_brand(db, identity)
                    db.execute("UPDATE style_brands SET name=?,name_key=?,description=?,updated_at=? "
                               "WHERE brand_id=? AND id=?",
                               (payload.name, key, payload.description, timestamp, self.brand, identity))
                else:
                    identity = uuid.uuid4().hex
                    db.execute("INSERT INTO style_brands(brand_id,id,name,name_key,description,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                               (self.brand, identity, payload.name, key, payload.description, actor, timestamp, timestamp))
                fields = [key for key in BRAND_FIELDS if key in payload.model_fields_set]
                if fields:
                    db.execute('UPDATE style_brands SET ' + ','.join(key+'=?' for key in fields) +
                               ' WHERE brand_id=? AND id=?', [*(getattr(payload, key) for key in fields), self.brand, identity])
        except sqlite3.IntegrityError as error:
            raise HTTPException(409, "已存在同名品牌") from error
        return self.style_brand(identity)

    def create_source(self, title: str, prompt: str, note: str, blobs: list[MediaBlob], account_id: str,
                      style_brand_id: str = "default", previous: dict | None = None) -> dict:
        if not title.strip():
            raise HTTPException(400, "请填写风格来源名称")
        if not blobs and not prompt.strip():
            raise HTTPException(400, "请上传参考图片或填写提示词")
        if len(blobs) > 12:
            raise HTTPException(400, "每个风格来源最多 12 张图片")
        source_id = uuid.uuid4().hex
        references = [{"sha": item.sha, "ext": item.ext, "width": item.width, "height": item.height}
                      for item in blobs]
        if previous:
            references = list({item['sha']: item for item in [*previous['media'], *references]}.values())
            if len(references) > 120:
                raise HTTPException(400, '每个风格最多保留 120 张解析样本')
        with self.store.write() as db:
            self._style_brand(db, style_brand_id)
            db.execute("INSERT INTO style_sources(id,brand_id,title,media_json,prompt_text,note,created_by,created_at,"
                       "style_brand_id) VALUES(?,?,?,?,?,?,?,?,?)",
                       (source_id, self.brand, title.strip(), json.dumps(references), prompt.strip(), note.strip(),
                        account_id, now_ms(), style_brand_id))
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
        brand = self.style_brand(source["style_brand_id"])
        source.update(brand_name=brand["name"], brand_description=brand["description"], profile={key: brand[key] for key in BRAND_FIELDS})
        return source

    def analyze_job(self, ctx, payload: dict) -> dict:
        source = self.source(payload["source_id"])
        videos = source["media"]
        user = (f"所属品牌：{source['brand_name']}\n品牌说明：{source['brand_description']}\n"
                f"文案规则：{source['profile']['copy_rules']}\n品牌调性：{source['profile']['tone']}\n"
                f"品牌故事：{source['profile']['story']}\n视觉方向：{source['profile']['visual_direction']}\n"
                f"风格原始提示词：\n{source['prompt_text']}\n\n管理员备注：\n{source['note']}")
        model = payload.get("model", "")
        async def run():
            if len(videos) > 4:
                parts = []
                for index in range(0, len(videos), 4):
                    ctx.check_cancelled()
                    ctx.progress(index / (len(videos) + 1), "正在分组解析参考图片")
                    value = await self.analysis.run(SCHEMA, StyleAnalysis, user=user, media=videos[index:index+4],
                                                    model_override=model)
                    parts.append(value["analysis"])
                while len(parts) > 4:
                    reduced = []
                    for start in range(0, len(parts), 4):
                        ctx.check_cancelled()
                        combined = await self.analysis.run(SCHEMA, StyleAnalysis,
                            user=user + "\n合并本组共有风格：\n" + json.dumps(parts[start:start+4], ensure_ascii=False),
                            model_override=model)
                        reduced.append(combined["analysis"])
                    parts = reduced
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
            style_brand_id=source["style_brand_id"],
            name=source["title"], source_id=source["id"], tags=analysis.style.tags, analysis=analysis,
            compiled=render_strength(analysis, videos),
            cover=ReferenceImage(sha=videos[0]["sha"], ext=videos[0]["ext"]) if videos else None,
            model=result["model"],
        )
        if payload.get('template_id'):
            prior = self.admin_template(payload['template_id'])['draft']
            draft = draft.model_copy(update={'category': prior['category'], 'disclose_prompt': prior['disclose_prompt']})
        ctx.check_cancelled()
        template = self.save_draft(draft, ctx.account_id or "admin", template_id=payload.get("template_id"), expected_updated_at=payload.get('expected_updated_at'))
        return {"template_id": template["id"], "model": result["model"]}

    def _template(self, db, template_id: str):
        row = db.execute("SELECT * FROM style_templates WHERE brand_id=? AND id=?", (self.brand, template_id)).fetchone()
        if not row:
            raise HTTPException(404, "风格模板不存在")
        return row

    def save_draft(self, draft: StyleDraft, actor: str, template_id: str | None = None, expected_updated_at: int | None = None) -> dict:
        source = self.source(draft.source_id) if draft.source_id else None
        timestamp = now_ms()
        with self.store.write() as db:
            current = self._template(db, template_id) if template_id else None
            if expected_updated_at is not None and current['updated_at'] != expected_updated_at:
                raise PermanentJobError('草稿已更新，请基于最新草稿重新追加样本')
            if "style_brand_id" not in draft.model_fields_set:
                group = current["style_brand_id"] if current is not None else source["style_brand_id"] if source else "default"
                draft = draft.model_copy(update={"style_brand_id":group})
            self._style_brand(db, draft.style_brand_id)
            if source and source["style_brand_id"] != draft.style_brand_id:
                raise HTTPException(400, "风格来源与模板必须属于同一个品牌")
            if current is not None and current["style_brand_id"] != draft.style_brand_id:
                raise HTTPException(400, "已有风格不能跨品牌移动，请在目标品牌下创建新风格")
            body = draft.model_dump_json()
            if template_id:
                db.execute("UPDATE style_templates SET draft_json=?,updated_at=? WHERE id=?", (body, timestamp, template_id))
            else:
                template_id = uuid.uuid4().hex
                db.execute(
                    "INSERT INTO style_templates(id,brand_id,name,category,tags_json,status,source_id,draft_json,created_by,"
                    "created_at,updated_at,style_brand_id) VALUES(?,?,?,?,?,'draft',?,?,?,?,?,?)",
                    (template_id, self.brand, draft.name, draft.category, json.dumps(draft.tags), draft.source_id,
                     body, actor, timestamp, timestamp, draft.style_brand_id),
                )
        return self.admin_template(template_id)

    def admin_template(self, template_id: str) -> dict:
        with self.store.read() as db:
            row = self._template(db, template_id)
        result = dict(row)
        result["draft"] = json.loads(result.pop("draft_json"))
        result["tags"] = json.loads(result.pop("tags_json"))
        result["draft"].setdefault("style_brand_id", result["style_brand_id"])
        result["brand_name"] = self.style_brand(result["style_brand_id"])["name"]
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
        with self.store.read() as db:
            template = self._template(db, template_id)
            brand = self._style_brand(db, template["style_brand_id"])
            public.update(style_brand_id=brand["id"], brand_name=brand["name"])
        if not public["disclose_prompt"]:
            for key in ("positive_core", "keywords", "negative"):
                analysis["generation"].pop(key, None)
        public.update(id=template_id, version=version["version"], analysis=analysis,
                      references=[{**item, "url": style_image_url(item)} for item in compiled["reference_images"]])
        if public["disclose_prompt"]:
            public["compiled"] = compiled
        return public

    def catalog(self, *, category="", query="", cursor="", limit=60, style_brand_id="") -> dict:
        with self.store.read() as db:
            if style_brand_id:
                self._style_brand(db, style_brand_id)
            cursor_key = (-1, "")
            if cursor:
                key = self._template(db, cursor)
                if style_brand_id and key["style_brand_id"] != style_brand_id:
                    raise HTTPException(400, "分页位置不属于当前品牌")
                cursor_key = (key["sort"], key["id"])
            rows = db.execute(
                "SELECT t.id,t.style_brand_id,b.name AS brand_name,t.use_count,v.version,v.public_json FROM style_templates t "
                "JOIN style_template_versions v ON v.template_id=t.id AND v.version=t.current_version "
                "JOIN style_brands b ON b.brand_id=t.brand_id AND b.id=t.style_brand_id "
                "WHERE t.brand_id=? AND t.status='published' AND (?='' OR t.category=?) "
                "AND (?='' OR t.style_brand_id=?) "
                "AND (?='' OR instr(lower(t.name),lower(?))>0 OR instr(lower(t.tags_json),lower(?))>0) "
                "AND (t.sort,t.id)>(?,?) ORDER BY t.sort,t.id LIMIT ?",
                (self.brand, category, category, style_brand_id, style_brand_id, query, query, query, *cursor_key, limit + 1),
            ).fetchall()
        return {"items": [{**json.loads(row["public_json"]), "id": row["id"], "version": row["version"],
                           "use_count": row["use_count"], "style_brand_id":row["style_brand_id"],
                           "brand_name":row["brand_name"]} for row in rows[:limit]],
                "next_cursor": rows[limit - 1]["id"] if len(rows)>limit else None}

    def admin_catalog(self, status: str = "", style_brand_id: str = "") -> list[dict]:
        with self.store.read() as db:
            if style_brand_id:
                self._style_brand(db, style_brand_id)
            rows = db.execute(
                "SELECT t.id,t.style_brand_id,b.name AS brand_name,t.status,t.current_version,t.updated_at,t.use_count,t.draft_json "
                "FROM style_templates t JOIN style_brands b ON b.brand_id=t.brand_id AND b.id=t.style_brand_id "
                "WHERE t.brand_id=? AND (?='' OR t.status=?) AND (?='' OR t.style_brand_id=?) "
                "ORDER BY t.updated_at DESC,t.id DESC LIMIT 200",
                (self.brand, status, status, style_brand_id, style_brand_id),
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
