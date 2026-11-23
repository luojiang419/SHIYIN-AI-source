"""Portable, password-encrypted API configuration backups."""

from __future__ import annotations

import base64
import hashlib
import json
import os
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


FORMAT = "shiyin-api-backup"
VERSION = 1
MAX_FILE_BYTES = 8 * 1024 * 1024
KDF_N = 2**14


def _encoded(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def _decoded(value: str) -> bytes:
    return base64.b64decode(value, validate=True)


def seal_api_backup(providers: list[dict[str, Any]], secrets: dict[str, str], password: str, extras: dict | None = None) -> bytes:
    if len(password) < 8:
        raise ValueError("备份密码至少需要 8 个字符")
    salt, nonce = os.urandom(16), os.urandom(12)
    key = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=KDF_N, r=8, p=1, dklen=32)
    payload = json.dumps(
        {"providers": providers, "secrets": secrets, "extras": extras or {}}, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    encrypted = AESGCM(key).encrypt(nonce, payload, FORMAT.encode("ascii"))
    envelope = {
        "format": FORMAT, "version": VERSION, "kdf": "scrypt-16384-8-1",
        "salt": _encoded(salt), "nonce": _encoded(nonce), "data": _encoded(encrypted),
    }
    result = json.dumps(envelope, separators=(",", ":")).encode("utf-8")
    if len(result) > MAX_FILE_BYTES:
        raise ValueError("API 配置备份超过 8 MiB 上限")
    return result


def open_api_backup(raw: bytes, password: str) -> dict[str, Any]:
    if not raw or len(raw) > MAX_FILE_BYTES:
        raise ValueError("备份文件为空或超过 8 MiB 上限")
    try:
        envelope = json.loads(raw)
        if not isinstance(envelope, dict):
            raise ValueError("备份文件结构无效")
        if envelope.get("format") != FORMAT or envelope.get("version") != VERSION:
            raise ValueError("不支持的 API 配置备份格式")
        if envelope.get("kdf") != "scrypt-16384-8-1":
            raise ValueError("不支持的备份加密方式")
        salt, nonce, encrypted = (_decoded(envelope[key]) for key in ("salt", "nonce", "data"))
        if len(salt) != 16 or len(nonce) != 12:
            raise ValueError("备份文件结构无效")
        key = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=KDF_N, r=8, p=1, dklen=32)
        payload = json.loads(AESGCM(key).decrypt(nonce, encrypted, FORMAT.encode("ascii")))
    except InvalidTag as exc:
        raise ValueError("备份密码错误或文件已损坏") from exc
    except (UnicodeError, TypeError, KeyError, json.JSONDecodeError, base64.binascii.Error) as exc:
        raise ValueError("备份文件结构无效") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("providers"), list) or not isinstance(payload.get("secrets"), dict):
        raise ValueError("备份内容无效")
    ids = []
    if not payload["providers"] or len(payload["providers"]) > 1000:
        raise ValueError("备份平台数量无效")
    for item in payload["providers"]:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"].strip():
            raise ValueError("备份中存在无效平台")
        ids.append(item["id"])
        for field in ("image_models", "chat_models", "video_models"):
            if field in item and (not isinstance(item[field], list) or not all(isinstance(v, str) for v in item[field])):
                raise ValueError("备份模型列表无效")
    if not isinstance(payload.get("extras", {}), dict):
        raise ValueError("备份专用配置无效")
    if len(ids) != len(set(ids)):
        raise ValueError("备份中存在重复平台 ID")
    if not all(isinstance(k, str) and isinstance(v, str) for k, v in payload["secrets"].items()):
        raise ValueError("备份中存在无效密钥")
    return payload


def preview_api_import(current: list[dict[str, Any]], incoming: list[dict[str, Any]]) -> dict[str, Any]:
    current_ids = {str(item.get("id") or "") for item in current}
    incoming_ids = {str(item.get("id") or "") for item in incoming}
    return {
        "total": len(incoming),
        "updated": len(current_ids & incoming_ids),
        "added": len(incoming_ids - current_ids),
        "retained": len(current_ids - incoming_ids),
    }


def merge_api_import(current: list[dict[str, Any]], incoming: list[dict[str, Any]]) -> list[dict[str, Any]]:
    incoming_ids = {str(item["id"]) for item in incoming}
    return [*incoming, *(item for item in current if str(item.get("id") or "") not in incoming_ids)]
