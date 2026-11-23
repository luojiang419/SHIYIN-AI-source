"""SHIYIN AI 宿主适配层。

本模块随 Atlas 同步到 ``canvas_core/atlas``。主项目只负责传入现有的
provider 与账户存储能力，Atlas 不读取、复制或持久化 API Key。
"""
from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Callable

from .. import api_network as httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from . import ai_provider
from .analysis_response import parse_analysis_response
from .edit_jobs import configure_runtime as configure_jobs
from .edit_jobs import router as jobs_router
from .local_edits import router as local_router
from .layer_edits import router as layers_router
from .task_history import router as history_router


def create_router(
    *,
    data_root: Callable[[], Path],
    provider: Callable[[str], dict],
    provider_key: Callable[[str], str],
    providers: Callable[[], list[dict]],
    image_protocol: Callable[[dict, str], str],
    image_readiness: Callable[[dict], dict] | None = None,
    generate_image: Callable | None = None,
    analyze_image: Callable | None = None,
    analysis_route: Callable | None = None,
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
            models = list(dict.fromkeys(value.get("image_models") or []))
            if models:
                readiness = image_readiness(value) if image_readiness else {
                    "ready": value.get("enabled") is not False and bool(provider_key(value["id"]).strip()),
                    "reason": "平台已禁用" if value.get("enabled") is False else "未配置 API Key",
                }
                options.append({"id": value["id"], "name": value.get("name") or value["id"],
                                "models": models, "configured": bool(readiness["ready"]),
                                "unavailable_reason": "" if readiness["ready"] else readiness["reason"]})
        return options

    def validate_generation_settings(provider_id: str, model: str) -> dict:
        chosen = next((item for item in generation_options() if item["id"] == provider_id), None)
        if not chosen:
            raise HTTPException(400, "所选图片平台不存在或未配置图片模型，请刷新生成参数")
        if not chosen["configured"]:
            raise HTTPException(400, "所选图片平台不可用：" + chosen["unavailable_reason"])
        selected_model = model or chosen["models"][0]
        if selected_model not in chosen["models"]:
            raise HTTPException(400, "所选图片模型不可用，请刷新生成参数")
        return {"provider_id": chosen["id"], "model": selected_model}

    def capabilities() -> dict:
        vision = analysis_route() if analysis_route else None
        options = generation_options()
        ready = [item for item in options if item["configured"]]
        preferred = next((item for item in ready if item["id"] == "shiying"), ready[0] if ready else options[0] if options else None)
        return {
            "configured": any(item["configured"] for item in options),
            "generator_available": any(item["configured"] for item in options),
            "provider": preferred["id"] if preferred else "shiying",
            "generation_model": preferred["models"][0] if preferred else "gemini-3-pro-image-preview",
            "generation_options": options,
            "analysis_model": (vision or {}).get("model", "" if analysis_route else "gemini-2.5-flash"),
            "analysis_provider": (vision or {}).get("provider_id", "" if analysis_route else "shiying"),
            "analysis_configured": bool(vision) if analysis_route else bool(provider_key("shiying")),
            "resolution": "2K",
            "max_images": 14,
            "max_replacement_references": 10,
            "max_group_slots": 10,
            "max_concurrency": 4,
            "automatic_retries": 0,
            "all_image_providers": generate_image is not None,
        }

    def endpoint(value: dict, model: str, *, analysis: bool = False) -> str:
        base = str(value.get("base_url") or "https://api.tiantoken.com").rstrip("/")
        custom = str(value.get("image_generation_endpoint") or "").strip() if not analysis else ""
        if custom:
            return custom if custom.startswith("http") else base + "/" + custom.lstrip("/")
        return f"{base}/v1beta/models/{model.removeprefix('models/')}:generateContent"

    def request_image(prompt: str, images: list[Path], aspect: str, resolution: str, settings: dict) -> bytes:
        selection = validate_generation_settings(settings.get("provider_id", "shiying"), settings.get("model", ""))
        value = current_provider(selection["provider_id"])
        model = selection["model"]
        if image_protocol(value, model) != "gemini":
            if generate_image is None:
                raise ai_provider.ProviderError("当前宿主尚未接入所选图片平台的生成通道，请更新后重试")
            try:
                return generate_image(prompt, images, aspect, resolution, {**settings, **selection})
            except (httpx.TimeoutException, TimeoutError) as error:
                raise ai_provider.ProviderError("图片服务响应超时，结果状态未知；请先核对任务记录，未自动重试", uncertain=True) from error
            except HTTPException as error:
                raise ai_provider.ProviderError(str(error.detail), uncertain=error.status_code >= 500 or error.status_code == 408) from error
            except httpx.HTTPStatusError as error:
                code = error.response.status_code
                raise ai_provider.ProviderError(f"所选图片平台请求失败（HTTP {code}），未自动重试", uncertain=code >= 500 or code == 408) from error
            except httpx.HTTPError as error:
                raise ai_provider.ProviderError("所选图片平台连接中断，结果状态未知；未自动重试", uncertain=True) from error
        key = provider_key(selection["provider_id"]).strip()
        if not key and image_readiness is None:
            raise ai_provider.ProviderError("请先在 API 设置中配置所选图片平台的密钥")
        parts = [{"text": prompt}]
        for image in images:
            parts.append({"inlineData": {"mimeType": "image/png", "data": base64.b64encode(image.read_bytes()).decode("ascii")}})
        body = {"contents": [{"role": "user", "parts": parts}], "generationConfig": {"responseModalities": ["TEXT", "IMAGE"], "imageConfig": {"aspectRatio": aspect, "imageSize": resolution}}}
        try:
            response = httpx.post(endpoint(value, model), headers={"Authorization": f"Bearer {key}"} if key else {}, json=body, timeout=330,
                                  extensions={"api_provider_id": selection["provider_id"]})
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict) or not isinstance(payload.get("candidates", []), list):
                raise ValueError("invalid image response")
            for candidate in payload.get("candidates", []):
                if not isinstance(candidate, dict):
                    raise ValueError("invalid image candidate")
                for part in candidate.get("content", {}).get("parts", []):
                    inline = part.get("inlineData") or {}
                    if inline.get("data"):
                        return base64.b64decode(inline["data"], validate=True)
        except httpx.TimeoutException as error:
            raise ai_provider.ProviderError("SHIYIN 图片服务响应超时，结果状态未知；请先核对任务记录，未自动重试", uncertain=True) from error
        except httpx.HTTPStatusError as error:
            code = error.response.status_code
            reason = {400: "请求参数被拒绝", 401: "身份验证失败", 403: "访问被拒绝", 404: "模型或接口不存在",
                      408: "请求超时", 413: "素材过大", 429: "请求限流或额度受限"}.get(code, "服务端异常" if code >= 500 else "请求未成功")
            raise ai_provider.ProviderError(f"SHIYIN 图片接口失败（HTTP {code}：{reason}）；未自动重试",
                                            uncertain=code >= 500 or code == 408) from error
        except httpx.RequestError as error:
            raise ai_provider.ProviderError("SHIYIN 图片接口连接中断，结果状态未知；请先核对任务记录，未自动重试", uncertain=True) from error
        except (ValueError, TypeError, AttributeError) as error:
            raise ai_provider.ProviderError("SHIYIN 图片接口响应格式无效，结果状态未知；请先核对任务记录，未自动重试", uncertain=True) from error
        # 仅显示枚举对应的说明，不保存响应正文、请求头、服务地址或密钥。
        reasons = {"SAFETY": "服务安全检查未通过", "IMAGE_SAFETY": "图片安全检查未通过",
                   "PROHIBITED_CONTENT": "服务拒绝了本次内容", "IMAGE_PROHIBITED_CONTENT": "服务拒绝了本次图片内容",
                   "MAX_TOKENS": "响应达到长度上限", "NO_IMAGE": "模型未生成图片"}
        feedback = payload.get("promptFeedback") or {}
        block_reason = feedback.get("blockReason") if isinstance(feedback, dict) else None
        reason = reasons.get(block_reason) if isinstance(block_reason, str) else None
        for candidate in payload.get("candidates", []):
            finish_reason = candidate.get("finishReason")
            reason = reason or (reasons.get(finish_reason) if isinstance(finish_reason, str) else None)
        raise ai_provider.ProviderError("SHIYIN 图片接口未返回图片" + (f"（{reason}）" if reason else "") + "；未自动重试")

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
        if analyze_image is not None:
            return analyze_image(image, prompt, additional, response_schema=response_schema)
        key = provider_key("shiying").strip()
        if not key:
            raise ai_provider.ProviderError("自动服装定位需要配置拾影 API Key；也可使用标定范围精修，尚未提交生图", code="analysis_auth")
        model = "gemini-2.5-flash"
        parts = [{"text": prompt}]
        for item in [image, *additional]:
            parts.append({"inlineData": {"mimeType": "image/png", "data": base64.b64encode(item.read_bytes()).decode("ascii")}})
        config = {"responseMimeType": "application/json", "temperature": 0.1}
        if response_schema is not None:
            config["responseSchema"] = response_schema
        try:
            response = httpx.post(endpoint(current_provider("shiying"), model, analysis=True), headers={"Authorization": f"Bearer {key}"}, json={"contents": [{"role": "user", "parts": parts}], "generationConfig": config}, timeout=120,
                                  extensions={"api_provider_id": "shiying"})
        except httpx.HTTPError as error:
            raise ai_provider.ProviderError("视觉定位连接中断或超时，请重新识别或使用标定范围精修；尚未提交生图", code="analysis_transport") from error
        return parse_analysis_response(response)

    def artifact_url(path: Path) -> str:
        return "/api/atlas/artifacts/" + path.resolve().relative_to(data_root().resolve()).as_posix()

    ai_provider.configure_runtime(capabilities=capabilities, generate=generate, analyze=analyze)
    configure_jobs(data_root=data_root, artifact_url=artifact_url, prefix="/api/atlas", default_scene=root / "templates/collage-03/scene.json",
                   validate_generation_settings=validate_generation_settings)
    router = APIRouter()
    router.include_router(jobs_router, prefix="/api/atlas")
    router.include_router(local_router, prefix="/api/atlas")
    router.include_router(layers_router, prefix="/api/atlas")
    router.include_router(history_router, prefix="/api/atlas")

    @router.get("/api/atlas/artifacts/{path:path}")
    def artifact(path: str):
        target = (data_root() / path).resolve()
        if not target.is_relative_to(data_root().resolve()) or not target.is_file():
            raise HTTPException(404, "产物不存在")
        return FileResponse(target)

    return router
