import pytest

from canvas_core.platform.scoring import ScoredCase, ScoringSpec, auc, backtest, evaluate, spearman, weighted_jaccard
from canvas_core.platform.viral_schema import ViralFeatures


def features(spec, score, tag, *, quality=None):
    ratings = {dimension.id: {"score": score, "evidence": "商品全部在画幅内"} for dimension in spec.dimensions}
    if quality is not None:
        ratings["quality"]["score"] = quality
    return ViralFeatures.model_validate({
        "visual": {"composition": tag, "subject_ratio": .65, "color": {"palette": [], "temperature": tag, "saturation": "低"},
                   "lighting": tag, "background": tag, "clutter": "低"},
        "product": {"visibility": "完整", "selling_points_visible": [], "detail_clarity": "清楚", "color_accuracy_risk": ""},
        "model": {"present": False, "pose": "", "expression": "", "gaze": "", "styling_match": ""},
        "text_overlay": {"present": False, "area_ratio": 0, "readability": "", "messages": []},
        "emotion_story": {"mood": [], "scene_story": "", "lifestyle_signal": ""},
        "technical_quality": {"sharpness": 4, "artifacts": [], "ai_look": 1, "resolution_ok": True},
        "platform_fit": {"aspect_ratio": "1:1", "main_image_rules": ["主体清楚"], "thumbnail_legibility": 4},
        "audience_signals": {"age_hint": [], "gender_hint": "", "price_tier_hint": "", "style_tribe": []},
        "tags": [tag], "dimension_ratings": ratings,
    })


def test_weighted_scoring_caps_low_quality_and_flags_small_sample():
    spec = ScoringSpec()
    sample = features(spec, 4, "暖灰")
    same = ScoredCase("hit-1", "静物", "淘宝", "hit", sample)
    other = ScoredCase("low-1", "静物", "淘宝", "poor", features(spec, 2, "冷光"))
    irrelevant = ScoredCase("foreign", "静物", "抖音", "hit", sample)
    score = evaluate(sample, [same, other, irrelevant], spec, category="静物", channel="淘宝", correction=1)
    assert score["rule_score"] == 75
    assert score["relative_position"] > 99
    assert score["grade"] == "S"
    assert score["confidence"] == "low"
    assert score["nearest_hit"][0]["case_id"] == "hit-1"
    assert len(score["nearest_hit"]) == 1
    assert score["notice"] == "预评估"
    low_quality = evaluate(features(spec, 5, "暖灰", quality=1), [same, other], spec,
                           category="静物", channel="淘宝", correction=2)
    assert low_quality["score"] == 50
    assert low_quality["grade"] == "C"
    assert weighted_jaccard(["A", "B"], ["a", "C"], {"a": 3}) == .6


def test_five_fold_backtest_distinguishes_separable_and_neutral_samples():
    spec = ScoringSpec()
    cases = []
    for index in range(60):
        hit = index >= 40
        samples = features(spec, 5 if hit else (2 if index < 15 else 3), "高质量" if hit else "常规")
        cases.append(ScoredCase(str(index), "服装", "淘宝", "hit" if hit else "normal", samples, index / 59))
    result = backtest(cases, spec)
    assert result["auc"] > .9
    assert result["spearman"] > .3
    assert result["eligible"]
    assert result["fold_sizes"] == [12] * 5
    assert not any(item["case_id"] in {near["case_id"] for near in item["nearest_hit"] + item["nearest_low"]}
                   for item in result["cases"])
    assert len(result["roc"]) > 2
    neutral = features(spec, 3, "相同")
    indistinguishable = [ScoredCase(case.id, case.category, case.channel, case.label, neutral, case.sales_percentile)
                          for case in cases]
    assert backtest(indistinguishable, spec)["auc"] == .5
    assert not backtest(indistinguishable, spec)["eligible"]
    assert auc([1, 1], [True, False]) == .5
    assert spearman([1, 2, 3], [3, 2, 1]) == pytest.approx(-1)
