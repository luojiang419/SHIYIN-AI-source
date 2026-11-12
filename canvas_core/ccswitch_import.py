from __future__ import annotations

import json
import os
import sqlite3
import urllib.parse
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
