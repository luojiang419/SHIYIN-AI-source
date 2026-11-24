from __future__ import annotations

import asyncio
import hashlib
import json
import sqlite3
import uuid
from collections import defaultdict
from datetime import date
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import Field, model_validator

from ..accounts import now_ms
from .jobs import PermanentJobError
from .media import MediaBlob
from .scoring import CaseLabel, ScoredCase, ScoringSpec, backtest
from .style_schema import Labels, Ratio, Short, Structured
from .viral_schema import ViralFeatures


FEATURES = "viral_features.v1"
COMPARISON = "viral_compare.v1"
DEFAULT_CHANNELS = ("淘宝", "天猫", "抖音", "小红书", "拼多多", "京东", "其他")
Amount = Annotated[float, Field(ge=0, le=1e15)]


class SalesMetrics(Structured):
    exposure: Amount | None = None
    click_rate: Ratio | None = None
    add_to_cart_rate: Ratio | None = None
    favorite_rate: Ratio | None = None
    conversion: Ratio | None = None
    sales: Amount | None = None
    gmv: Amount | None = None
    return_rate: Ratio | None = None
    roi: Amount | None = None

    @model_validator(mode="after")
    def has_conversion_input(self):
        if self.sales is None and self.conversion is None:
            raise ValueError("销量和转化率至少填写一项")
        return self


class AudienceProfile(Structured):
    gender_share: dict[Short, Ratio] = Field(default_factory=dict, max_length=8)
    age_share: dict[Short, Ratio] = Field(default_factory=dict, max_length=12)
    city_share: dict[Short, Ratio] = Field(default_factory=dict, max_length=12)
    regions: list[Short] = Field(default_factory=list, max_length=5)
    interests: Labels = Field(default_factory=list)


class ConsumerProfile(Structured):
    order_value_range: list[Amount] = Field(default_factory=list, max_length=2)
    price_sensitivity: Literal["", "low", "medium", "high"] = ""
    motives: Labels = Field(default_factory=list)
    repeat_rate: Ratio | None = None
    member_rate: Ratio | None = None


class CaseDraft(Structured):
    style_brand_id: str = Field(default='default', pattern=r'^(default|[a-f0-9]{32})$')
    title: str = Field(min_length=1,max_length=120)
    sku: Short = ""
    category: str = Field(min_length=1,max_length=120)
    sub_category: Short = ""
    channel: str = Field(min_length=1,max_length=120)
    price_band: Short = ""
    image_type: Short = ""
    launched_at: date | None = None
    period: Short = ""
    metrics: SalesMetrics
    audience: AudienceProfile = Field(default_factory=AudienceProfile)
    consumer: ConsumerProfile = Field(default_factory=ConsumerProfile)
    label: CaseLabel = "normal"
    label_source: Literal["manual", "rule"] = "manual"
    note: str = Field(default="",max_length=1000)


class DictChange(Structured):
    kind: Literal["category","channel","interest","motive"]
    value: str = Field(min_length=1,max_length=120)
    parent: Short | None = None
    sort: int = Field(default=0,ge=0,le=10_000)


class VersionDraft(Structured):
    spec: ScoringSpec
    note: str = Field(default="",max_length=500)


class LabelRule(Structured):
    category: Short = ""
    channel: Short = ""
    metric: Literal["sales","conversion"] = "sales"
    hit_percentile: Ratio = .90
    potential_percentile: Ratio = .70
    poor_percentile: Ratio = .30
    absolute_hit: Amount | None = None

    @model_validator(mode="after")
    def validate_thresholds(self):
        if not self.poor_percentile < self.potential_percentile < self.hit_percentile:
            raise ValueError("滞销、潜力和爆款阈值必须递增")
        return self


feature_fields = ("rubric_1", "rubric_3", "rubric_5", "name", "id")


def feature_signature(spec: ScoringSpec) -> str:
    dims = [{key: getattr(item,key) for key in feature_fields} for item in spec.dimensions]
    encoded = json.dumps(sorted(dims,key=lambda item:item["id"]),ensure_ascii=False,sort_keys=True).encode()
    return f"{FEATURES}:{hashlib.sha256(encoded).hexdigest()[:16]}"


class ViralDatabase:
    def __init__(self, store, media, analysis) -> None:
        self.store = store
        self.media = media
        self.analysis = analysis
        self.brand = media.config.brand_id

    def seed(self, categories: list[str]) -> None:
        with self.store.write() as db:
            for kind, values in (("category",categories),("channel",DEFAULT_CHANNELS)):
                db.executemany("INSERT OR IGNORE INTO dict_entries(brand_id,kind,value,sort) VALUES(?,?,?,?)",
                               [(self.brand,kind,value,index) for index,value in enumerate(values)])
            spec = ScoringSpec()
            now = now_ms()
            db.execute(
                "INSERT OR IGNORE INTO scoring_models(brand_id,id,version,status,config_json,feature_version,"
                "prompt_versions_json,created_by,created_at,activated_at) VALUES(?,?,1,'active',?,?,?,?,?,?)",
                (self.brand,"default",spec.model_dump_json(),feature_signature(spec),
                 json.dumps({"extract":FEATURES,"compare":COMPARISON}),"system",now,now),
            )

    def dicts(self) -> dict:
        items = defaultdict(list)
        with self.store.read() as db:
            for row in db.execute("SELECT kind,value,parent,sort FROM dict_entries WHERE brand_id=? ORDER BY sort,value",(self.brand,)):
                items[row["kind"]].append(dict(row))
        return dict(items)

    def save_dict(self, value: DictChange) -> None:
        with self.store.write() as db:
            db.execute("INSERT INTO dict_entries VALUES(?,?,?,?,?) ON CONFLICT(brand_id,kind,value) "
                       "DO UPDATE SET parent=excluded.parent,sort=excluded.sort",
                       (self.brand,value.kind,value.value,value.parent,value.sort))

    def _case(self, db, identity: str):
        row = db.execute("SELECT * FROM viral_cases WHERE brand_id=? AND id=? AND deleted_at IS NULL",(self.brand,identity)).fetchone()
        if not row:
            raise HTTPException(404,"案例不存在")
        return row

    def case(self, identity: str) -> dict:
        with self.store.read() as db:
            return open_case(self._case(db,identity))

    def save_case(self, payload: CaseDraft, actor: str, blobs: list[MediaBlob] | None = None,
                  *, identity: str = "", source: str = "manual", work_ref: str | None = None,
                  import_key: str | None = None) -> dict:
        timestamp = now_ms()
        try:
            with self.store.write() as db:
                if import_key:
                    previous=db.execute("SELECT * FROM viral_cases WHERE brand_id=? AND import_key=?",
                                        (self.brand,import_key)).fetchone()
                    if previous:
                        return open_case(previous)
                old = self._case(db,identity) if identity else None
                for kind,value in (("category",payload.category),("channel",payload.channel)):
                    if not db.execute("SELECT 1 FROM dict_entries WHERE brand_id=? AND kind=? AND value=?",
                                      (self.brand,kind,value)).fetchone():
                        raise HTTPException(400,"品类或投放渠道不在字典中")
                if not blobs and not old:
                    raise HTTPException(400,"案例至少需要一张图片")
                if blobs and len(blobs)>8:
                    raise HTTPException(400,"每个案例最多 8 张图片")
                values = payload.model_dump(mode="json",exclude={"metrics","audience","consumer"})
                if old and 'style_brand_id' not in payload.model_fields_set:
                    values['style_brand_id'] = old['style_brand_id']
                if not db.execute("SELECT 1 FROM style_brands WHERE brand_id=? AND id=?", (self.brand,values['style_brand_id'])).fetchone():
                    raise HTTPException(400,"案例所属品牌不存在")
                values.update({
                    f"{key}_json": json.dumps(getattr(payload,key).model_dump(mode="json",exclude_none=True),ensure_ascii=False)
                    for key in ("metrics","audience","consumer")
                })
                values["updated_at"] = timestamp
                if blobs:
                    values["media_json"] = json.dumps([{"sha":item.sha,"ext":item.ext,"width":item.width,"height":item.height}
                                                        for item in blobs])
                if old:
                    if blobs or any(old[field] != values[field] for field in ("category","channel","sub_category")):
                        values.update(features_json=None,feature_version=None,analysis_status="pending")
                    assignment = ",".join(key+"=?" for key in values)
                    db.execute("UPDATE viral_cases SET "+assignment+" WHERE id=? AND brand_id=?",
                               (*values.values(),identity,self.brand))
                else:
                    identity = uuid.uuid4().hex
                    values.update(id=identity,brand_id=self.brand,source=source,work_ref=work_ref,
                                  created_by=actor,created_at=timestamp,import_key=import_key)
                    db.execute(f"INSERT INTO viral_cases({','.join(values)}) VALUES({','.join('?' for _ in values)})",
                               tuple(values.values()))
                for blob in blobs or []:
                    self.media.add_reference(db,f"viral:{identity}",blob,actor,"admin")
        except sqlite3.IntegrityError as exc:
            raise HTTPException(409,"相同 SKU、渠道和统计周期的案例已存在") from exc
        return self.case(identity)

    def list_cases(self, *, category="",channel="",label="",status="",source="",cursor="",limit=60) -> dict:
        with self.store.read() as db:
            start = (2**63-1,"")
            if cursor:
                row = db.execute("SELECT created_at,id FROM viral_cases WHERE brand_id=? AND id=?",(self.brand,cursor)).fetchone()
                if not row:
                    raise HTTPException(400,"案例分页游标无效")
                start = tuple(row)
            rows = db.execute(
                "SELECT * FROM viral_cases WHERE brand_id=? AND deleted_at IS NULL "
                "AND (?='' OR category=?) AND (?='' OR channel=?) AND (?='' OR label=?) "
                "AND (?='' OR analysis_status=?) AND (?='' OR source=?) "
                "AND (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT ?",
                (self.brand,category,category,channel,channel,label,label,status,status,source,source,*start,limit+1),
            ).fetchall()
        return {"items":[open_case(row) for row in rows[:limit]],
                "next_cursor":rows[limit-1]["id"] if len(rows)>limit else None}

    def remove_case(self, identity: str) -> None:
        with self.store.write() as db:
            self._case(db,identity)
            db.execute("UPDATE viral_cases SET deleted_at=?,updated_at=? WHERE brand_id=? AND id=?",
                       (now_ms(),now_ms(),self.brand,identity))

    def apply_rules(self, rule: LabelRule) -> dict:
        grouped = defaultdict(list)
        updates = skipped = 0
        with self.store.write() as db:
            rows = db.execute(
                "SELECT id,category,channel,metrics_json,label,label_source FROM viral_cases WHERE brand_id=? "
                "AND deleted_at IS NULL AND (?='' OR category=?) AND (?='' OR channel=?)",
                (self.brand,rule.category,rule.category,rule.channel,rule.channel),
            ).fetchall()
            for row in rows:
                value = json.loads(row["metrics_json"]).get(rule.metric)
                if value is not None:
                    grouped[(row["category"],row["channel"])].append((float(value),row))
            for entries in grouped.values():
                entries.sort(key=lambda pair:(pair[0],pair[1]["id"]))
                indices = defaultdict(list)
                for index,(value,row) in enumerate(entries):
                    indices[value].append(index)
                if len(entries)<10 and rule.absolute_hit is None:
                    skipped += 1
                    continue
                for value,row in entries:
                    tied = indices[value]
                    percentile = (tied[0]+tied[-1])/(2*max(1,len(entries)-1)) if len(entries)>=10 else None
                    label = row["label"]
                    if row["label_source"] == "rule":
                        if rule.absolute_hit is not None and value >= rule.absolute_hit:
                            label = "hit"
                        elif percentile is not None:
                            label = ("hit" if percentile >= rule.hit_percentile else
                                     "potential" if percentile >= rule.potential_percentile else
                                     "poor" if percentile <= rule.poor_percentile else "normal")
                    db.execute("UPDATE viral_cases SET label=?,sales_percentile=? WHERE brand_id=? AND id=?",
                               (label,percentile,self.brand,row["id"]))
                    updates += 1
        return {"updated":updates,"small_groups":skipped}

    def model(self, identity: str = "", version: int | None = None) -> dict:
        with self.store.read() as db:
            if identity and version:
                row = db.execute("SELECT * FROM scoring_models WHERE brand_id=? AND id=? AND version=?",
                                 (self.brand,identity,version)).fetchone()
            else:
                row = db.execute("SELECT * FROM scoring_models WHERE brand_id=? AND status='active'",(self.brand,)).fetchone()
        if not row:
            raise HTTPException(404,"评分模型不存在")
        return open_model(row)

    def model_versions(self) -> list[dict]:
        with self.store.read() as db:
            return [open_model(row) for row in db.execute(
                "SELECT * FROM scoring_models WHERE brand_id=? ORDER BY created_at DESC,version DESC LIMIT 100",(self.brand,),
            )]

    def create_model(self, draft: VersionDraft, actor: str) -> dict:
        with self.store.write() as db:
            version = db.execute("SELECT coalesce(max(version),0)+1 FROM scoring_models WHERE brand_id=? AND id='default'",
                                 (self.brand,)).fetchone()[0]
            db.execute("INSERT INTO scoring_models(brand_id,id,version,status,config_json,feature_version,"
                       "prompt_versions_json,note,created_by,created_at) VALUES(?,'default',?,'draft',?,?,?,?,?,?)",
                       (self.brand,version,draft.spec.model_dump_json(),feature_signature(draft.spec),
                        json.dumps({"extract":FEATURES,"compare":COMPARISON}),draft.note,actor,now_ms()))
        return self.model("default",version)

    def activate(self, identity: str, version: int) -> dict:
        self.model(identity,version)
        with self.store.write() as db:
            db.execute("UPDATE scoring_models SET status='retired' WHERE brand_id=? AND status='active'",(self.brand,))
            db.execute("UPDATE scoring_models SET status='active',activated_at=? WHERE brand_id=? AND id=? AND version=?",
                       (now_ms(),self.brand,identity,version))
        return self.model(identity,version)

    def training_cases(self, signature: str, style_brand_id: str = '') -> list[ScoredCase]:
        with self.store.read() as db:
            rows = db.execute("SELECT id,category,channel,label,sales_percentile,features_json,media_json,embedding "
                              "FROM viral_cases WHERE brand_id=? AND deleted_at IS NULL AND analysis_status='ready' "
                              "AND feature_version=? AND (?='' OR style_brand_id=?)",(self.brand,signature,style_brand_id,style_brand_id)).fetchall()
        return [ScoredCase(id=row["id"],category=row["category"],channel=row["channel"],label=row["label"],
                           features=ViralFeatures.model_validate_json(row["features_json"]),sales_percentile=row["sales_percentile"],
                           asset_sha=json.loads(row["media_json"])[0]["sha"],
                           embedding=tuple(json.loads(row["embedding"])) if row["embedding"] else ()) for row in rows]

    async def extract(self, model: dict, media: list[dict], context: dict, *, force=False) -> dict:
        spec = ScoringSpec.model_validate(model["config"])
        rubric = [{key:getattr(item,key) for key in feature_fields} for item in spec.dimensions]
        result = await self.analysis.run(FEATURES,ViralFeatures,media=media,
                                         user=json.dumps({"context":context,"dimension_rubrics":rubric},ensure_ascii=False),
                                         force=force)
        ids = {dimension.id for dimension in spec.dimensions}
        if ids != result["analysis"]["dimension_ratings"].keys():
            raise PermanentJobError("解析结果未包含评分模型要求的全部维度")
        return result

    def case_job(self, ctx, payload: dict) -> dict:
        case = self.case(payload["case_id"])
        model = self.model(payload.get("model_id",""),payload.get("model_version"))
        ctx.progress(.1,"正在提取案例特征")
        result = asyncio.run(self.extract(model,case["media"],{key:case[key] for key in ("category","channel","image_type")}))
        ctx.check_cancelled()
        with self.store.write() as db:
            changed = db.execute(
                "UPDATE viral_cases SET features_json=?,feature_version=?,feature_tags=?,analysis_status='ready',updated_at=? "
                "WHERE brand_id=? AND id=? AND updated_at=? AND deleted_at IS NULL",
                (json.dumps(result["analysis"],ensure_ascii=False),model["feature_version"],
                 json.dumps(result["analysis"]["tags"],ensure_ascii=False),now_ms(),self.brand,case["id"],case["updated_at"]),
            ).rowcount
        if not changed:
            raise PermanentJobError("解析期间案例已变更，请重新提取")
        return {"case_id":case["id"],"model":result["model"]}

    def backtest_job(self, ctx, payload: dict) -> dict:
        model = self.model(payload["model_id"],payload["model_version"])
        cases = self.training_cases(model["feature_version"])
        if len(cases)<5:
            raise PermanentJobError("当前特征版本不足 5 个案例，请先提取案例特征")
        ctx.progress(.2,"正在执行五折回测")
        outcome = backtest(cases,ScoringSpec.model_validate(model["config"]))
        ctx.check_cancelled()
        outcome["sample_count"] = len(cases)
        with self.store.write() as db:
            db.execute("UPDATE scoring_models SET backtest_json=? WHERE brand_id=? AND id=? AND version=?",
                       (json.dumps(outcome,ensure_ascii=False),self.brand,model["id"],model["version"]))
        return {key:outcome[key] for key in ("auc","spearman","eligible","sample_count")}


def open_case(row) -> dict:
    result = dict(row)
    for key in ("media","metrics","audience","consumer","features"):
        raw = result.pop(key+"_json")
        result[key] = json.loads(raw) if raw else None
    return result


def open_model(row) -> dict:
    result = dict(row)
    for key in ("config","prompt_versions","calibration","backtest"):
        raw = result.pop(key+"_json")
        result[key] = json.loads(raw) if raw else None
    return result
