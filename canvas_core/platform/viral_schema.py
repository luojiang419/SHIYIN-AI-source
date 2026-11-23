from __future__ import annotations

from typing import Annotated

from pydantic import Field

from .style_schema import Labels, PaletteColor, Ratio, Short, Structured, Text


Rating = Annotated[int, Field(ge=1, le=5, strict=True)]


class ViralColor(Structured):
    palette: list[PaletteColor] = Field(max_length=8)
    temperature: Short
    saturation: Short


class VisualFeatures(Structured):
    composition: Short
    subject_ratio: Ratio
    color: ViralColor
    lighting: Short
    background: Short
    clutter: Short


class ProductFeatures(Structured):
    visibility: Short
    selling_points_visible: Labels
    detail_clarity: Short
    color_accuracy_risk: Text


class ModelFeatures(Structured):
    present: bool
    pose: Short
    expression: Short
    gaze: Short
    styling_match: Short


class TextOverlay(Structured):
    present: bool
    area_ratio: Ratio
    readability: Short
    messages: Labels


class EmotionStory(Structured):
    mood: Labels
    scene_story: Text
    lifestyle_signal: Text


class TechnicalQuality(Structured):
    sharpness: Rating
    artifacts: Labels
    ai_look: Rating
    resolution_ok: bool


class PlatformFit(Structured):
    aspect_ratio: Short
    main_image_rules: Labels
    thumbnail_legibility: Rating


class AudienceSignals(Structured):
    age_hint: Labels
    gender_hint: Short
    price_tier_hint: Short
    style_tribe: Labels


class DimensionRating(Structured):
    score: Rating
    evidence: Annotated[str, Field(min_length=1, max_length=1000)]


class ViralFeatures(Structured):
    visual: VisualFeatures
    product: ProductFeatures
    model: ModelFeatures
    text_overlay: TextOverlay
    emotion_story: EmotionStory
    technical_quality: TechnicalQuality
    platform_fit: PlatformFit
    audience_signals: AudienceSignals
    tags: Labels
    dimension_ratings: dict[str, DimensionRating] = Field(max_length=30)


class Improvement(Structured):
    dimension_id: Short
    change: Text
    expected_impact: Text


class ComparativeReview(Structured):
    correction: Annotated[float, Field(ge=-2, le=2)]
    rationale: Text
    improvements: list[Improvement] = Field(max_length=3)
