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


def _codex_home(home: Path, codex_home: Optional[Path] = None) -> Path:
    if codex_home is not None:
        return Path(codex_home)
    configured = os.environ.get("CODEX_HOME")
    return Path(configured) if configured else home / ".codex"


def _normalized_allowed_url(value: Any) -> str:
    text = str(value or "").strip().rstrip("/")
    if not text:
        return ""
    parsed = urllib.parse.urlsplit(text)
    if parsed.scheme.lower() != "https" or (parsed.hostname or "").lower() != CCSWITCH_ALLOWED_HOST:
        return ""
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return ""
    return CCSWITCH_ALLOWED_BASE_URL


def _base_url_from_codex_config(path: Path) -> str:
    if tomllib is None or not path.is_file():
        return ""
    try:
        config = tomllib.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, tomllib.TOMLDecodeError):
        return ""
    direct = _normalized_allowed_url(config.get("openai_base_url"))
    if direct:
        return direct
    provider_id = str(config.get("model_provider") or "").strip()
    providers = config.get("model_providers")
    provider = providers.get(provider_id) if isinstance(providers, dict) and provider_id else None
    return _normalized_allowed_url(provider.get("base_url")) if isinstance(provider, dict) else ""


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
    provider_id = str(config.get("model_provider") or "").strip()
    providers = config.get("model_providers")
    provider = providers.get(provider_id) if isinstance(providers, dict) and provider_id else None
    return _normalized_allowed_url(provider.get("base_url")) if isinstance(provider, dict) else ""


def read_current_codex_candidate(
    *,
    home: Optional[Path] = None,
    codex_home: Optional[Path] = None,
    database_path: Optional[Path] = None,
) -> Optional[dict[str, str]]:
    """只读提取 CC Switch 当前 Codex 供应商，返回值包含后端内部使用的 Key。"""
    resolved_home = _user_home(home)
    db_path = Path(database_path) if database_path is not None else resolved_home / ".cc-switch" / "cc-switch.db"
    if not db_path.is_file():
        return None
    live_base_url = _base_url_from_codex_config(_codex_home(resolved_home, codex_home) / "config.toml")
    connection: Optional[sqlite3.Connection] = None
    try:
        connection = _readonly_database(db_path)
        row = connection.execute(
            """
            SELECT p.id, p.name, p.settings_config
            FROM providers p
            WHERE p.app_type = 'codex' AND p.is_current = 1
            LIMIT 1
            """
        ).fetchone()
        endpoint_url = ""
        if row is not None:
            try:
                endpoint = connection.execute(
                    """
                    SELECT url FROM provider_endpoints
                    WHERE provider_id = ? AND app_type = 'codex'
                    ORDER BY id DESC LIMIT 1
                    """,
                    (row["id"],),
                ).fetchone()
                endpoint_url = str(endpoint["url"] or "") if endpoint is not None else ""
            except sqlite3.Error:
                endpoint_url = ""
    except (sqlite3.Error, OSError):
        return None
    finally:
        if connection is not None:
            connection.close()
    if row is None:
        return None
    try:
        settings = json.loads(str(row["settings_config"] or "{}"))
    except (TypeError, ValueError, json.JSONDecodeError):
        return None
    auth = settings.get("auth") if isinstance(settings, dict) else None
    api_key = str(auth.get("OPENAI_API_KEY") or "").strip() if isinstance(auth, dict) else ""
    endpoint_url = _normalized_allowed_url(endpoint_url)
    settings_url = _settings_base_url(settings) if isinstance(settings, dict) else ""
    base_url = live_base_url or endpoint_url or settings_url
    if not base_url or not api_key:
        return None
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


def public_candidate(candidate: Optional[dict[str, str]]) -> Optional[dict[str, str]]:
    if not candidate:
        return None
    return {key: value for key, value in candidate.items() if key != "api_key" and key != "provider_id"}
