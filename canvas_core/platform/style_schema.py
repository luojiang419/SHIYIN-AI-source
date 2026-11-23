from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field


Text = Annotated[str, Field(max_length=1000)]
Short = Annotated[str, Field(max_length=120)]
Labels = Annotated[list[Short], Field(max_length=40)]
Ratio = Annotated[float, Field(ge=0, le=1)]


class Structured(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Composition(Structured):
    type: Short
    subject_ratio: Short
    notes: Text


class PaletteColor(Structured):
    hex: Annotated[str, Field(pattern=r"^#[A-Fa-f0-9]{6}$")]
    role: Short
    ratio: Ratio


class Color(Structured):
    palette: list[PaletteColor] = Field(max_length=8)
    temperature: Short
    saturation: Short
    contrast: Short


class Lighting(Structured):
    type: Short
    direction: Short
    quality: Short
    shadow: Text


class Artistic(Structured):
    composition: Composition
    color: Color
    lighting: Lighting
    mood: Labels
    aesthetic_school: Labels


class Camera(Structured):
    shot: Short
    angle: Short
    focal_length: Short
    depth_of_field: Short


class ImageQuality(Structured):
    sharpness: Short
    grain: Short
    retouch: Text


class PostProcessing(Structured):
    grading: Text
    film_emulation: Short


class Technical(Structured):
    camera: Camera
    image_quality: ImageQuality
    post_processing: PostProcessing


class StyleTraits(Structured):
    tags: Labels
    era_culture: Short
    materials_textures: Labels
    references: Labels


class TextLayout(Structured):
    has_text: bool
    area_ratio: Ratio


class Commerce(Structured):
    product_presentation: Text
    model_pose: Text
    scene_props: Labels
    text_layout: TextLayout
    target_channels: Labels
    target_audience_hint: Text


class Keyword(Structured):
    text: Short
    weight: float = Field(ge=0.1, le=2.0)


class Recommended(Structured):
    models: Labels
    aspect_ratios: Labels
    quality: Short


class Generation(Structured):
    positive_core: Text
    keywords: list[Keyword] = Field(max_length=30)
    negative: Text
    recommended: Recommended
    reference_usage: Text


class Consistency(Structured):
    common_traits: Labels
    variance: Labels
    confidence: Ratio


class StyleAnalysis(Structured):
    summary: Text
    artistic: Artistic
    technical: Technical
    style: StyleTraits
    commerce: Commerce
    generation: Generation
    consistency: Consistency


class StyleRef(Structured):
    template_id: Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
    version: int | None = Field(default=None, ge=1)
    strength: Literal["light", "standard", "strong"] = "standard"


class ReferenceImage(Structured):
    sha: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    ext: Literal["png", "jpg", "webp", "gif", "bmp", "tiff", "avif"]
    role: Literal["style"] = "style"
    usage: Short = "color_light"


class StyleScope(Structured):
    surfaces: list[Literal["ecommerce", "canvas", "assistant", "online"]] = Field(default_factory=list, max_length=4)
    operations: Labels = Field(default_factory=list)


class CompiledStyle(Structured):
    positive: Text = ""
    keywords: list[Keyword] = Field(default_factory=list, max_length=30)
    negative: Text = ""
    params: dict[str, Short] = Field(default_factory=dict, max_length=8)
    reference_images: list[ReferenceImage] = Field(default_factory=list, max_length=12)
    scope: StyleScope = Field(default_factory=StyleScope)
    strength_levels: dict[Literal["light", "standard", "strong"], Text] = Field(default_factory=dict)
