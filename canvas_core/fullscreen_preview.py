"""全屏查看偏好与整套收藏，沿用账号设置和现有素材库。"""
from __future__ import annotations

import hashlib
import json
import threading
from pathlib import Path
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field


class PreviewSettings(BaseModel):
    mode: Literal["compact", "detailed"]


class PreviewFavorite(BaseModel):
    url: str = Field(min_length=1, max_length=8192)
    name: str = Field(default="", max_length=200)
    source_key: str = Field(default="", max_length=500)
    generation: dict[str, Any] = Field(default_factory=dict)


def clean_snapshot(value):
    if isinstance(value, dict):
        return {key: clean_snapshot(item) for key, item in value.items()
                if str(key).lower().replace("-", "_") not in
                {"api_key", "apikey", "authorization", "password", "access_token", "secret", "cookie", "headers"}}
    if isinstance(value, list):
        return [clean_snapshot(item) for item in value]
    return value


def register_fullscreen_preview(app, ctx):
    lock = threading.RLock()
    # 启动分组迁移会“读旧库→整理文件夹→整库写回”，必须与收藏原子写入互斥。
    # 同时保护首次空库初始化，防止并发 GET 用默认库覆盖刚创建的收藏。
    original_load = ctx["load_asset_library"]
    original_save = ctx["save_asset_library"]
    def guarded_load():
        with lock:
            return original_load()
    def guarded_save(value):
        with lock:
            return original_save(value)
    ctx["load_asset_library"] = guarded_load
    ctx["save_asset_library"] = guarded_save
    migration = ctx.get("migrate_asset_library_into_dirs")
    if migration:
        def guarded_migration():
            with lock:
                return migration()
        ctx["migrate_asset_library_into_dirs"] = guarded_migration

    def account():
        key = str(ctx["current_account_id"]() or "")
        if not key:
            raise HTTPException(401, "请先登录")
        return key

    def library_id():
        return "preview_" + hashlib.sha256(account().encode()).hexdigest()[:12]

    def find_library(lib):
        return next((item for item in lib.get("libraries", []) if item.get("id") == library_id()), None)

    @app.get("/api/canvas-preview/settings")
    def get_settings():
        value = ctx["DATABASE"].get_setting("fullscreen_preview:" + account(), {})["value"]
        return {"mode": "compact" if isinstance(value, dict) and value.get("mode") == "compact" else "detailed", "account_scope": hashlib.sha256(account().encode()).hexdigest()[:16], "prompt_records": bool(ctx.get('preserve_image_generation'))}

    @app.put("/api/canvas-preview/settings")
    def save_settings(payload: PreviewSettings):
        ctx["DATABASE"].save_setting("fullscreen_preview:" + account(), {"mode": payload.mode})
        return get_settings()

    @app.get("/api/canvas-preview/favorites")
    def get_favorites():
        library = find_library(ctx["load_asset_library"]())
        items = [item for cat in (library or {}).get("categories", []) for item in cat.get("items", [])]
        return {"items": list(reversed(items)), "library_id": library_id()}

    @app.post("/api/canvas-preview/favorites")
    def save_favorite(payload: PreviewFavorite):
        generation = clean_snapshot(payload.generation)
        run = generation.get("run", {})
        if not isinstance(run, dict) or not isinstance(run.get("refs", []), list) or len(run.get("refs", [])) > 20:
            raise HTTPException(422, "生成参考信息无效或超过 20 张")
        try:
            raw = json.dumps(generation, sort_keys=True, ensure_ascii=False, allow_nan=False)
        except (ValueError, TypeError):
            raise HTTPException(422, "生成信息格式无效")
        if len(raw.encode()) > 2 * 1024 * 1024:
            raise HTTPException(413, "生成信息过大")
        source = ctx["output_file_from_url"](payload.url)
        if not source or ctx["asset_library_media_kind"](source) != "image":
            raise HTTPException(422, "请先将图片导入本地后再收藏")
        key = hashlib.sha256(((payload.source_key or payload.url) + "\n" + raw).encode()).hexdigest()
        with lock:
            lib = ctx["load_asset_library"]()
            library = find_library(lib)
            if library:
                for cat in library.get("categories", []):
                    for item in cat.get("items", []):
                        if item.get("favorite_key") == key:
                            return {"item": item, "existing": True}
            else:
                library = {"id": library_id(), "name": "全屏收藏", "type": "asset", "categories": []}
                lib.setdefault("libraries", []).append(library)
            if not library["categories"]:
                library["categories"].append({"id": library_id() + "_images", "name": "图片与生成信息", "type": "image", "dir": library_id(), "items": []})
            category = library["categories"][0]
            copied = []
            try:
                _, item = ctx["make_asset_library_item"](source, payload.name or Path(source).name, subdir=category["dir"])
                copied.append(ctx["output_file_from_url"](item["url"]))
                refs = generation.get("run", {}).get("refs", [])
                if isinstance(refs, list):
                    cache = {}
                    for ref in refs[:20]:
                        if not isinstance(ref, dict):
                            continue
                        original = ref.get("url", "")
                        local = ctx["output_file_from_url"](original)
                        if local and ctx["asset_library_media_kind"](local) == "image":
                            if original not in cache:
                                _, stored = ctx["make_asset_library_item"](local, ref.get("name") or Path(local).name, subdir=category["dir"])
                                cache[original] = stored["url"]
                                copied.append(ctx["output_file_from_url"](stored["url"]))
                            ref["original_url"] = original
                            ref["url"] = cache[original]
                # 重放请求同样改用已保留的参考图，避免原结果被清理后无法恢复。
                request = generation.get("run", {}).get("image_request", {})
                if isinstance(request, dict):
                    request["reference_images"] = generation.get("run", {}).get("refs", [])
                item.update(generation=generation, favorite_key=key, source_url=payload.url, source_key=payload.source_key)
                if ctx.get('preserve_image_generation'):
                    ctx['preserve_image_generation'](ctx['output_file_from_url'](item['url']),generation,item['url'])
                category["items"].append(item)
                ctx["save_asset_library"](lib)
            except Exception:
                for path in copied:
                    if path:
                        Path(path).unlink(missing_ok=True)
                raise
        return {"item": item, "existing": False}
