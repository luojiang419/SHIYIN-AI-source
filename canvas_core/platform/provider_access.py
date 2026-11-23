from __future__ import annotations

from fastapi import HTTPException


MODEL_LISTS = ("image_models", "video_models", "chat_models")


def allowed_model(provider: dict, model: str) -> bool:
    allowlist = provider.get("user_visible_models")
    return allowlist is None or model in allowlist


def restrict_catalog(item: dict, provider: dict) -> dict:
    item = dict(item)
    for field in MODEL_LISTS:
        if field in item:
            item[field] = [model for model in item[field] if allowed_model(provider, model)]
    for field in ("image_model_details", "ms_loras", "rh_apps", "rh_workflows"):
        if field in item and provider.get("user_visible_models") is not None:
            item[field] = [
                entry for entry in (item[field] or [])
                if allowed_model(provider, entry.get("model") or entry.get("id") or "")
            ]
    if "model_protocols" in item:
        item["model_protocols"] = {
            model: protocol for model, protocol in (item["model_protocols"] or {}).items()
            if allowed_model(provider, model)
        }
    item.pop("responses_endpoint", None)
    for field in ("image_generation_unavailable_reason", "chat_unavailable_reason"):
        if item.get(field):
            item[field] = "该能力暂未开通，请联系管理员"
    return item


def require_visible_model(provider: dict, model: str) -> None:
    if not allowed_model(provider, model):
        raise HTTPException(403, "该模型未对普通用户开放")
