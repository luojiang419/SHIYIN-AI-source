from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

from pydantic import BaseModel, ValidationError

from ..accounts import now_ms
from .jobs import PermanentJobError


FENCE = re.compile(r"\A```(?:json)?\s*(.*?)\s*```\Z", re.I | re.S)


class AnalysisEngine:
    def __init__(self, store, usage, *, resolve, call, brand_id: str = "default") -> None:
        self.store = store
        self.usage = usage
        self.resolve = resolve
        self.call = call
        self.brand_id = brand_id

    async def run(self, version: str, model: type[BaseModel], *, user: str, media: list[dict] | None = None,
                  model_override: str = "", force: bool = False) -> dict:
        media = media or []
        root = Path(__file__).parent
        prompt = (root / "prompts" / f"{version}.md").read_text(encoding="utf-8")
        schema = (root / "schemas" / f"{version}.json").read_text(encoding="utf-8")
        prompt_hash = hashlib.sha256((prompt + schema).encode()).hexdigest()
        transport = self.resolve(bool(media), model_override)
        provider_id = str((transport.get("provider") or {}).get("id") or "")
        model_id = str(transport.get("model") or "")
        key = hashlib.sha256(json.dumps(
            [self.brand_id, version, prompt_hash, provider_id, model_id, user, [item["sha"] for item in media]],
            ensure_ascii=False, separators=(",", ":"),
        ).encode()).hexdigest()
        with self.store.read() as db:
            existing = db.execute("SELECT result_json FROM analysis_cache WHERE key=?", (key,)).fetchone()
        if existing is not None and not force:
            return {"analysis": json.loads(existing["result_json"]), "model": model_id, "cached": True}
        system = prompt + "\n\n输出结构：\n" + schema
        raw = ""
        correction = ""
        for attempt in range(2):
            usage_id = self.usage.reserve("analysis", provider_id, model_id, ref=key)
            success = False
            try:
                raw = await self.call({**transport, "temperature": 0}, system, user + correction, media)
                match = FENCE.fullmatch(raw.strip())
                parsed = model.model_validate_json(match.group(1) if match else raw)
                success = True
            except ValidationError as exc:
                fields = [".".join(map(str, item["loc"])) + " " + item["type"]
                          for item in exc.errors(include_input=False, include_context=False)[:16]]
                correction = "\n\n上一次输出未通过校验，请修正：" + "；".join(fields)
            finally:
                self.usage.finish(usage_id, "succeeded" if success else "failed")
            if success:
                result = parsed.model_dump(mode="json")
                with self.store.write() as db:
                    db.execute(
                        "INSERT OR IGNORE INTO analysis_cache VALUES(?,?,?,?,?,?,?,?)",
                        (key, self.brand_id, version, prompt_hash, provider_id, model_id, json.dumps(result, ensure_ascii=False), now_ms()),
                    )
                return {"analysis": result, "model": model_id, "cached": False}
            if attempt == 1:
                with self.store.write() as db:
                    db.execute("INSERT INTO analysis_failures(brand_id,schema_version,model,raw_response,created_at) "
                               "VALUES(?,?,?,?,?)", (self.brand_id, version, model_id, raw[:40_000], now_ms()))
        raise PermanentJobError("解析输出未通过结构校验")
