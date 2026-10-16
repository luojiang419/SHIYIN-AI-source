"""SHIYIN AI 宿主适配层。

本模块随 Atlas 同步到 ``canvas_core/atlas``。主项目只负责传入现有的
provider 与账户存储能力，Atlas 不读取、复制或持久化 API Key。
"""
from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Callable

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from . import ai_provider
from .edit_jobs import configure_runtime as configure_jobs
from .edit_jobs import router as jobs_router
from .local_edits import router as local_router
from .layer_edits import router as layers_router


def create_router(
    *,
    data_root: Callable[[], Path],
    provider: Callable[[str], dict],
    provider_key: Callable[[str], str],
    providers: Callable[[], list[dict]],
    image_protocol: Callable[[dict, str], str],
) -> APIRouter:
    """创建挂载到 SHIYIN AI 的 Atlas 路由。"""

    root = Path(__file__).resolve().parent

    def current_provider(provider_id: str = "shiying") -> dict:
        value = dict(provider(provider_id) or {})
        if not value:
            raise ai_provider.ProviderError("请先在 API 设置中配置并启用图片服务")
        return value

    def generation_options() -> list[dict]:
        options = []
        for value in providers():
            if value.get("enabled") is False:
                continue
            models = [model for model in value.get("image_models") or [] if image_protocol(value, model) == "gemini"]
            if models:
                options.append({"id": value["id"], "name": value.get("name") or value["id"],
                                "models": models, "configured": bool(provider_key(value["id"]))})
        return options

    def validate_generation_settings(provider_id: str, model: str) -> dict:
        chosen = next((item for item in generation_options() if item["id"] == provider_id), None)
        if not chosen:
            raise HTTPException(400, "所选图片平台不支持重构视界所需的 2K/4K 参考图生成")
        selected_model = model or chosen["models"][0]
        if selected_model not in chosen["models"]:
            raise HTTPException(400, "所选图片模型不可用，请刷新生成参数")
        return {"provider_id": chosen["id"], "model": selected_model}

    def capabilities() -> dict:
        options = generation_options()
        preferred = next((item for item in options if item["id"] == "shiying"), options[0] if options else None)
        return {
            "configured": any(item["configured"] for item in options),
            "generator_available": any(item["configured"] for item in options),
            "provider": preferred["id"] if preferred else "shiying",
            "generation_model": preferred["models"][0] if preferred else "gemini-3-pro-image-preview",
            "generation_options": options,
            "analysis_model": "gemini-2.5-flash",
            "resolution": "2K",
            "max_images": 14,
            "max_replacement_references": 6,
            "max_group_slots": 6,
            "max_concurrency": 4,
            "automatic_retries": 0,
        }

    def endpoint(value: dict, model: str) -> str:
        base = str(value.get("base_url") or "https://www.shiying-api.com").rstrip("/")
        custom = str(value.get("image_generation_endpoint") or "").strip()
        if custom:
            return custom if custom.startswith("http") else base + "/" + custom.lstrip("/")
        return f"{base}/v1beta/models/{model.removeprefix('models/')}:generateContent"

    def request_image(prompt: str, images: list[Path], aspect: str, resolution: str, settings: dict) -> bytes:
        selection = validate_generation_settings(settings.get("provider_id", "shiying"), settings.get("model", ""))
        value = current_provider(selection["provider_id"])
        key = provider_key(selection["provider_id"]).strip()
        if not key:
            raise ai_provider.ProviderError("请先在 API 设置中配置所选图片平台的密钥")
        model = selection["model"]
        parts = [{"text": prompt}]
        for image in images:
            parts.append({"inlineData": {"mimeType": "image/png", "data": base64.b64encode(image.read_bytes()).decode("ascii")}})
        body = {"contents": [{"role": "user", "parts": parts}], "generationConfig": {"responseModalities": ["TEXT", "IMAGE"], "imageConfig": {"aspectRatio": aspect, "imageSize": resolution}}}
        try:
            response = httpx.post(endpoint(value, model), headers={"Authorization": f"Bearer {key}"}, json=body, timeout=330)
            response.raise_for_status()
            payload = response.json()
            for candidate in payload.get("candidates", []):
                for part in candidate.get("content", {}).get("parts", []):
                    inline = part.get("inlineData") or {}
                    if inline.get("data"):
                        return base64.b64decode(inline["data"])
        except httpx.TimeoutException as error:
            raise ai_provider.ProviderError("SHIYIN 图片服务响应超时，结果状态未知；请先核对任务记录，未自动重试", uncertain=True) from error
        except (httpx.HTTPError, ValueError) as error:
            raise ai_provider.ProviderError("SHIYIN 图片服务未返回可用结果；请求未自动重试") from error
        raise ai_provider.ProviderError("SHIYIN 图片服务未返回图片")

    def generate(prompt: str, images: list[Path], aspect: str, output: Path, settings: dict) -> Path:
        output.mkdir(parents=True, exist_ok=True)
        target = output / "atlas-generated.png"
        resolution = settings.get("resolution", "2K")
        target.write_bytes(request_image(prompt, images, aspect, resolution, settings))
        manifest = {"mode": "image-to-image", "referenceImages": [str(item.resolve()) for item in images], "resolution": resolution,
                    "provider_id": settings.get("provider_id", "shiying"), "model": settings.get("model", ""),
                    "succeeded": 1, "results": [{"file": str(target)}]}
        (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        return target

    def analyze(image: Path, prompt: str, additional: list[Path], *, response_schema: dict | None = None) -> dict:
        key = provider_key("shiying").strip()
        model = "gemini-2.5-flash"
        parts = [{"text": prompt}]
        for item in [image, *additional]:
            parts.append({"inlineData": {"mimeType": "image/png", "data": base64.b64encode(item.read_bytes()).decode("ascii")}})
        config = {"responseMimeType": "application/json", "temperature": 0.1}
        if response_schema is not None:
            config["responseSchema"] = response_schema
        try:
            response = httpx.post(endpoint(current_provider("shiying"), model), headers={"Authorization": f"Bearer {key}"}, json={"contents": [{"role": "user", "parts": parts}], "generationConfig": config}, timeout=120)
            response.raise_for_status()
            text = "".join(part.get("text", "") for candidate in response.json().get("candidates", []) for part in candidate.get("content", {}).get("parts", []))
            return json.loads(text.removeprefix("```json").removesuffix("```").strip())
        except (httpx.HTTPError, ValueError, json.JSONDecodeError) as error:
            raise ai_provider.ProviderError("视觉分析服务未返回有效 JSON") from error

    def artifact_url(path: Path) -> str:
        return "/api/atlas/artifacts/" + path.resolve().relative_to(data_root().resolve()).as_posix()

    ai_provider.configure_runtime(capabilities=capabilities, generate=generate, analyze=analyze)
    configure_jobs(data_root=data_root, artifact_url=artifact_url, prefix="/api/atlas", default_scene=root / "templates/collage-03/scene.json",
                   validate_generation_settings=validate_generation_settings)
    router = APIRouter()
    router.include_router(jobs_router, prefix="/api/atlas")
    router.include_router(local_router, prefix="/api/atlas")
    router.include_router(layers_router, prefix="/api/atlas")

    @router.get("/api/atlas/artifacts/{path:path}")
    def artifact(path: str):
        target = (data_root() / path).resolve()
        if not target.is_relative_to(data_root().resolve()) or not target.is_file():
            raise HTTPException(404, "产物不存在")
        return FileResponse(target)

    return router
