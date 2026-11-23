from __future__ import annotations

import json
import asyncio
import hashlib
import os
import sqlite3
import urllib.parse
import time
from pathlib import Path
from typing import Any, Optional

try:
    import tomllib
except ModuleNotFoundError:  # pragma: no cover - supported desktop runtimes use Python 3.11+
    tomllib = None


CCSWITCH_ALLOWED_BASE_URL = "https://xsy-proxy.shiyingai.com"
CCSWITCH_ALLOWED_HOST = "xsy-proxy.shiyingai.com"
CCSWITCH_ASSISTANT_MODEL = "gpt-5.6-terra"
CCSWITCH_ASSISTANT_PROTOCOL = "responses"
CCSWITCH_RESPONSES_ENDPOINT = "/v1/responses"
_verified_candidate: tuple[str, float] = ("", 0.0)


async def validate_codex_candidate(candidate: dict[str, str]) -> dict[str, Any]:
    """用目标模型的一次极短 Responses 请求验证，成功短暂复用，避免确认时重复计费。"""
    from . import api_network as httpx

    global _verified_candidate
    if (candidate.get("base_url") != CCSWITCH_ALLOWED_BASE_URL
            or not candidate.get("api_key")):
        return {"ok": False, "message": "配置无效，请重新识别。"}
    fingerprint = hashlib.sha256(
        f"{CCSWITCH_ALLOWED_BASE_URL}\0{CCSWITCH_ASSISTANT_MODEL}\0{candidate['api_key']}".encode()
    ).hexdigest()
    if _verified_candidate[0] == fingerprint and _verified_candidate[1] > time.monotonic():
        return {"ok": True, "message": "最小请求验证通过。"}
    try:
        async with asyncio.timeout(15):
            async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
                response = await client.post(
                    CCSWITCH_ALLOWED_BASE_URL + CCSWITCH_RESPONSES_ENDPOINT,
                    headers={"Authorization": f"Bearer {candidate['api_key']}"},
                    json={"model": CCSWITCH_ASSISTANT_MODEL, "input": "Reply OK.",
                          "max_output_tokens": 16, "store": False, "stream": False},
                )
        status = response.status_code
        if status != 200:
            message = {
                401: "密钥无效或已过期，请在 CC Switch 中更新。",
                403: "密钥没有访问该模型的权限。",
                402: "账户余额不足，请检查服务账户。",
                404: "测试模型或 Responses 接口不可用。",
                429: "服务限流或额度不足，请稍后重试。",
            }.get(status, f"服务验证失败（HTTP {status}），请稍后重试。")
            return {"ok": False, "message": message}
        payload = response.json()
        output = payload.get("output") if isinstance(payload, dict) else None
        has_text = isinstance(output, list) and any(
            isinstance(item, dict) and item.get("type") == "message"
            and isinstance(item.get("content"), list)
            and any(isinstance(part, dict) and part.get("type") == "output_text"
                    and isinstance(part.get("text"), str) and part["text"].strip()
                    for part in item["content"])
            for item in output
        )
        if not has_text or payload.get("status") not in ("completed", "incomplete") or payload.get("error"):
            return {"ok": False, "message": "服务未返回有效模型回复，请稍后重试或检查模型权限。"}
    except (httpx.TimeoutException, TimeoutError):
        return {"ok": False, "message": "最小请求验证超时，请检查网络后重试。"}
    except (httpx.HTTPError, ValueError, TypeError):
        # 不回传上游错误正文或异常内容，避免泄露密钥和代理信息。
        return {"ok": False, "message": "无法完成最小请求验证，请检查网络和服务配置。"}
    _verified_candidate = (fingerprint, time.monotonic() + 300)
    return {"ok": True, "message": "最小请求验证通过。"}


def _user_home(home: Optional[Path] = None) -> Path:
    if home is not None:
        return Path(home)
    configured = os.environ.get("USERPROFILE") or os.environ.get("HOME")
    return Path(configured) if configured else Path.home()


def _normalized_allowed_url(value: Any) -> str:
    text = str(value or "").strip().rstrip("/")
    if not text:
        return ""
    try:
        parsed = urllib.parse.urlsplit(text)
        if parsed.port not in (None, 443):
            return ""
    except ValueError:
        return ""
    if parsed.scheme.lower() != "https" or (parsed.hostname or "").lower() != CCSWITCH_ALLOWED_HOST:
        return ""
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return ""
    return CCSWITCH_ALLOWED_BASE_URL


def _readonly_database(path: Path) -> sqlite3.Connection:
    uri = f"{path.resolve().as_uri()}?mode=ro"
    connection = sqlite3.connect(uri, uri=True, timeout=1.0)
    connection.row_factory = sqlite3.Row
    return connection


def _settings_base_url(settings: dict[str, Any]) -> str:
    raw = settings.get("config")
    if tomllib is None or not isinstance(raw, str):
        return ""
    try:
        config = tomllib.loads(raw)
    except tomllib.TOMLDecodeError:
        return ""
    direct = str(config.get("openai_base_url") or "").strip()
    if direct:
        return direct
    provider_id = str(config.get("model_provider") or "").strip()
    providers = config.get("model_providers")
    provider = providers.get(provider_id) if isinstance(providers, dict) and provider_id else None
    return str(provider.get("base_url") or "").strip() if isinstance(provider, dict) else ""


def read_current_codex_candidate(
    *,
    home: Optional[Path] = None,
    codex_home: Optional[Path] = None,
    database_path: Optional[Path] = None,
) -> Optional[dict[str, str]]:
    """离线只读查找目标 Codex 配置，优先当前项，地址和 Key 必须来自同一供应商。

    保留 codex_home 参数兼容旧调用；不依赖 Codex 生效文件、CC Switch 进程或代理。
    """
    resolved_home = _user_home(home)
    db_path = Path(database_path) if database_path is not None else resolved_home / ".cc-switch" / "cc-switch.db"
    if not db_path.is_file():
        return None
    connection: Optional[sqlite3.Connection] = None
    try:
        connection = _readonly_database(db_path)
        rows = connection.execute(
            """
            SELECT p.id, p.name, p.settings_config
            FROM providers p
            WHERE p.app_type = 'codex'
            ORDER BY p.is_current DESC, COALESCE(p.sort_index, 2147483647),
                     COALESCE(p.created_at, 0) DESC, p.id
            """
        ).fetchall()
        for row in rows:
            try:
                settings = json.loads(str(row["settings_config"] or "{}"))
            except (TypeError, ValueError):
                continue
            if not isinstance(settings, dict):
                continue
            auth = settings.get("auth")
            api_key = auth.get("OPENAI_API_KEY") if isinstance(auth, dict) else None
            if not isinstance(api_key, str) or not api_key.strip():
                continue
            api_key = api_key.strip()
            settings_url = _settings_base_url(settings)
            base_url = _normalized_allowed_url(settings_url)
            # 显式配置的地址优先，不能用历史端点或另一供应商的生效地址替代。
            if settings_url and not base_url:
                continue
            if not settings_url:
                base_url = _provider_endpoint_url(connection, str(row["id"]))
            if not base_url:
                continue
            return {
                "provider_id": str(row["id"] or ""),
                "provider_name": str(row["name"] or "CC Switch").strip() or "CC Switch",
                "base_url": base_url,
                "api_key": api_key,
                "key_preview": f"••••••••{api_key[-4:]}",
                "model": CCSWITCH_ASSISTANT_MODEL,
                "request_protocol": CCSWITCH_ASSISTANT_PROTOCOL,
                "protocol_label": "Responses API",
                "responses_endpoint": CCSWITCH_RESPONSES_ENDPOINT,
            }
    except (sqlite3.Error, OSError):
        return None
    finally:
        if connection is not None:
            connection.close()
    return None


def _provider_endpoint_url(connection: sqlite3.Connection, provider_id: str) -> str:
    try:
        endpoints = connection.execute(
            """
            SELECT url FROM provider_endpoints
            WHERE provider_id = ? AND app_type = 'codex'
            ORDER BY id DESC
            """,
            (provider_id,),
        ).fetchall()
    except sqlite3.Error:
        return ""
    for endpoint in endpoints:
        url = _normalized_allowed_url(endpoint["url"])
        if url:
            return url
    return ""


def public_candidate(candidate: Optional[dict[str, str]]) -> Optional[dict[str, str]]:
    if not candidate:
        return None
    return {key: value for key, value in candidate.items() if key != "api_key" and key != "provider_id"}
