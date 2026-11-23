from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass, field
from statistics import fmean
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .style_schema import Structured
from .viral_schema import ViralFeatures


DEFAULT_DIMENSIONS = (
    ("impact", "视觉冲击力", .14, "缩略图里主体难辨", "主体清楚但焦点较弱", "焦点清晰，缩小后仍有鲜明轮廓"),
    ("product_clarity", "商品呈现", .14, "商品被遮挡或主体不清", "完整可见，细节一般", "商品完整，关键结构和材质清楚"),
    ("composition", "构图与层次", .08, "元素杂乱，视线散", "构图平衡，层次一般", "主体、次要元素和留白层次明确"),
    ("color_appeal", "色彩吸引力", .10, "颜色冲突或脏灰", "配色可接受", "配色清晰统一，商品颜色可辨"),
    ("emotion", "情绪与场景感", .10, "场景与商品目的无关", "场景能说明基本用途", "场景和光线传达具体的使用感受"),
    ("audience_fit", "目标人群匹配", .12, "与已知投放定位明显冲突", "画面与目标定位大致相符", "可见视觉信号与给定定位明显一致"),
    ("platform_fit", "平台适配", .08, "画幅或主图规范明显不符", "符合画幅和基本可读性", "符合渠道规范，缩略图中仍可辨识"),
    ("selling_point", "卖点传达", .08, "看不出所述卖点", "通过画面可理解一部分", "核心卖点直接可见并有画面证据"),
    ("brand_fit", "品牌风格一致性", .08, "与给定品牌风格冲突", "符合部分品牌风格元素", "可见色调、光线与构图均符合给定风格"),
    ("quality", "技术质量", .08, "有明显畸形、乱码或失焦", "存在轻微瑕疵但可使用", "清晰且无明显 AI 或合成瑕疵"),
)


class Dimension(Structured):
    id: Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,47}$")]
    name: Annotated[str, Field(min_length=1, max_length=80)]
    weight: Annotated[float, Field(ge=0, le=100)]
    rubric_1: Annotated[str, Field(min_length=1, max_length=800)]
    rubric_3: Annotated[str, Field(min_length=1, max_length=800)]
    rubric_5: Annotated[str, Field(min_length=1, max_length=800)]


def default_dimensions() -> list[Dimension]:
    return [Dimension(id=key, name=name, weight=weight, rubric_1=one, rubric_3=three, rubric_5=five)
            for key, name, weight, one, three, five in DEFAULT_DIMENSIONS]


class ScoringSpec(Structured):
    dimensions: list[Dimension] = Field(default_factory=default_dimensions, min_length=1, max_length=30)
    alpha: float = Field(default=.6, ge=0, le=1)
    beta: float = Field(default=.4, ge=0, le=1)
    k: float = Field(default=8, gt=0, le=40)
    neighbors: int = Field(default=8, ge=1, le=30)
    threshold_s: int = Field(default=85, ge=0, le=100)
    threshold_a: int = Field(default=75, ge=0, le=100)
    threshold_b: int = Field(default=60, ge=0, le=100)
    tag_weights: dict[str, float] = Field(default_factory=dict, max_length=500)

    @model_validator(mode="after")
    def validate_weights(self):
        ids = [dimension.id for dimension in self.dimensions]
        if len(set(ids)) != len(ids) or not any(item.weight > 0 for item in self.dimensions):
            raise ValueError("维度必须唯一且至少有一项正权重")
        if not math.isclose(self.alpha + self.beta, 1, abs_tol=1e-8):
            raise ValueError("规则分和相对位置的权重总和应为 1")
        if not self.threshold_s > self.threshold_a > self.threshold_b:
            raise ValueError("S、A、B 级的阈值应依次降低")
        if any(not math.isfinite(weight) or weight <= 0 for weight in self.tag_weights.values()):
            raise ValueError("标签权重必须为有限正数")
        return self


CaseLabel = Literal["hit", "potential", "normal", "poor"]


@dataclass(frozen=True)
class ScoredCase:
    id: str
    category: str
    channel: str
    label: CaseLabel
    features: ViralFeatures
    sales_percentile: float | None = None
    embedding: tuple[float, ...] = field(default_factory=tuple)
    asset_sha: str = ""


def _tags(values: list[str]) -> set[str]:
    return {value.casefold().strip() for value in values if value.strip()}


def weighted_jaccard(left: list[str], right: list[str], weights: dict[str, float]) -> float:
    first, second = _tags(left), _tags(right)
    union = first | second
    if not union:
        return 0.0
    return sum(weights.get(tag, 1) for tag in first & second) / sum(weights.get(tag, 1) for tag in union)


def _matching_fields(features: ViralFeatures) -> tuple:
    return (features.visual.composition, features.visual.color.temperature, features.visual.color.saturation,
            features.visual.background, features.visual.lighting, features.visual.clutter,
            features.product.visibility, features.model.present, features.model.pose,
            features.platform_fit.aspect_ratio, features.text_overlay.present)


def _cosine(left: tuple[float, ...], right: tuple[float, ...]) -> float | None:
    if not left or len(left) != len(right):
        return None
    length = math.hypot(*left) * math.hypot(*right)
    if not length or not math.isfinite(length):
        return None
    return max(0.0, min(1.0, sum(first*second for first, second in zip(left, right)) / length))


def similarity(first: ViralFeatures, second: ViralFeatures, weights: dict[str, float],
               embeddings: tuple[tuple[float, ...], tuple[float, ...]] = ((), ())) -> float:
    tags = weighted_jaccard(first.tags, second.tags, weights)
    pairs = [(a, b) for a, b in zip(_matching_fields(first), _matching_fields(second)) if a != "" and b != ""]
    fields = sum(a == b for a, b in pairs) / len(pairs) if pairs else 0
    text = _cosine(*embeddings)
    return .6*tags + .4*fields if text is None else .4*tags + .3*fields + .3*text


def grade(score: float, spec: ScoringSpec) -> str:
    for label, threshold in (("S", spec.threshold_s), ("A", spec.threshold_a), ("B", spec.threshold_b)):
        if score >= threshold:
            return label
    return "C"


def evaluate(features: ViralFeatures, cases: list[ScoredCase], spec: ScoringSpec, *,
             category: str, channel: str = "", correction: float = 0, calibrated: bool = False,
             degraded: bool = False, embedding: tuple[float, ...] = (), exclude_case: str = "",
             exclude_sha: str = "") -> dict:
    if not -2 <= correction <= 2:
        raise ValueError("对比修正值须位于 -2 到 +2")
    scores = {}
    total_weight = sum(dimension.weight for dimension in spec.dimensions)
    for dimension in spec.dimensions:
        rating = features.dimension_ratings.get(dimension.id)
        if rating is None:
            raise ValueError(f"特征缺少评分维度：{dimension.id}")
        scores[dimension.id] = {"name":dimension.name, "rating": rating.score, "score": (rating.score-1)*25,
                                "weight": dimension.weight/total_weight, "evidence": rating.evidence}
    rule = sum(value["score"]*value["weight"] for value in scores.values())
    scoped = [case for case in cases if case.category == category and (not channel or case.channel == channel)
              and case.id != exclude_case and (not exclude_sha or case.asset_sha != exclude_sha)]
    neighbors = [(similarity(features, case.features, spec.tag_weights, (embedding, case.embedding)), case) for case in scoped]
    hits = sorted(((score, case) for score, case in neighbors if case.label == "hit"), key=lambda pair: (-pair[0], pair[1].id))
    lows = sorted(((score, case) for score, case in neighbors if case.label in {"normal", "poor"}),
                  key=lambda pair: (-pair[0], pair[1].id))
    nearest_hit, nearest_low = hits[:spec.neighbors], lows[:spec.neighbors]
    delta = fmean(score for score, _ in nearest_hit) - fmean(score for score, _ in nearest_low) if hits and lows else 0
    relative = 100 / (1 + math.exp(-spec.k*delta))
    overall = min(100, max(0, spec.alpha*rule + spec.beta*relative + 5*correction))
    quality = scores["quality"]["rating"] if "quality" in scores else features.technical_quality.sharpness
    if quality < 2:
        overall = min(overall, 50)
    counts = {label: sum(case.label == label for case in scoped) for label in ("hit", "potential", "normal", "poor")}
    if len(hits) < 10 or len(lows) < 10 or degraded:
        confidence = "low"
    else:
        confidence = "high" if calibrated and min(counts.values()) >= 30 else "medium"
    def serialize(nearest):
        return [{"case_id": case.id, "label": case.label, "similarity": round(score, 6)} for score, case in nearest]
    return {
        "score": round(overall, 2), "grade": grade(overall, spec), "confidence": confidence, "dimensions": scores,
        "rule_score": round(rule, 2), "relative_position": round(relative, 2), "correction": correction,
        "sample_counts": counts, "nearest_hit": serialize(nearest_hit), "nearest_low": serialize(nearest_low),
        "notice": "预评估",
    }


def _ranks(values: list[float]) -> list[float]:
    indices = sorted(range(len(values)), key=values.__getitem__)
    result = [0.0]*len(values)
    start = 0
    while start<len(indices):
        end = start+1
        while end<len(indices) and values[indices[start]] == values[indices[end]]:
            end += 1
        for index in indices[start:end]:
            result[index] = (start+1+end)/2
        start=end
    return result


def auc(scores: list[float], labels: list[bool]) -> float | None:
    positives = sum(labels)
    negatives = len(labels)-positives
    if not positives or not negatives:
        return None
    ranks = _ranks(scores)
    return (sum(rank for rank,label in zip(ranks,labels) if label)-positives*(positives+1)/2)/(positives*negatives)


def spearman(left: list[float], right: list[float]) -> float | None:
    if len(left)<2:
        return None
    first, second = _ranks(left), _ranks(right)
    first_mean, second_mean = fmean(first), fmean(second)
    first = [item-first_mean for item in first]
    second = [item-second_mean for item in second]
    denominator = math.hypot(*first)*math.hypot(*second)
    return sum(a*b for a,b in zip(first,second))/denominator if denominator else None


def backtest(cases: list[ScoredCase], spec: ScoringSpec, corrections: dict[str, float] | None = None) -> dict:
    if len(cases)<5:
        raise ValueError("至少需要 5 个案例才能进行 5 折回测")
    groups = defaultdict(list)
    for case in sorted(cases, key=lambda item: item.id):
        groups[(case.category, case.channel, case.label)].append(case)
    folds = [[] for _ in range(5)]
    offset = 0
    for members in groups.values():
        for index, case in enumerate(members):
            folds[(offset+index)%5].append(case)
        offset += len(members)
    output = []
    sales = []
    for fold in folds:
        used = {case.id for case in fold}
        training = [case for case in cases if case.id not in used]
        for case in fold:
            result = evaluate(case.features, training, spec, category=case.category, channel=case.channel,
                              correction=(corrections or {}).get(case.id,0), embedding=case.embedding,
                              exclude_sha=case.asset_sha)
            result.update(case_id=case.id,label=case.label)
            output.append(result)
            if case.sales_percentile is not None:
                sales.append((result["score"],case.sales_percentile))
    scores = [item["score"] for item in output]
    hits = [item["label"]=="hit" for item in output]
    selected = [hit for hit,item in zip(hits,output) if item["grade"] in {"S","A"}]
    discrimination = auc(scores,hits)
    correlation = spearman([row[0] for row in sales],[row[1] for row in sales])
    roc = []
    count = sum(hits)
    if count and count<len(hits):
        for threshold in [101,*sorted(set(scores),reverse=True)]:
            roc.append({
                "threshold": threshold,
                "tpr": sum(score>=threshold and hit for score,hit in zip(scores,hits))/count,
                "fpr": sum(score>=threshold and not hit for score,hit in zip(scores,hits))/(len(hits)-count),
            })
    return {
        "auc": discrimination, "spearman": correlation,
        "top_grade_precision": sum(selected)/len(selected) if selected else None,
        "eligible": len(cases)>=60 and discrimination is not None and discrimination>=.70
                    and correlation is not None and correlation>=.30,
        "roc": roc, "cases": output, "fold_sizes": [len(fold) for fold in folds],
        "dimension_auc": {
            dimension.id: auc([item["dimensions"][dimension.id]["score"] for item in output],hits)
            for dimension in spec.dimensions
        },
    }
