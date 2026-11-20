from __future__ import annotations

from ipaddress import ip_address
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, field_validator

from ..media_integrity import atomic_write_bytes


def normalize_origin(value: str) -> str:
    try:
        parsed = urlsplit(value)
        port = parsed.port
        host = parsed.hostname
    except ValueError:
        return ""
    if (parsed.scheme not in ("http", "https") or not host
            or parsed.username is not None or parsed.path not in ("", "/")
            or "?" in value or "#" in value
            or any(character.isspace() or character in "\\\\" for character in value)):
        return ""
    host = f"[{host}]" if ":" in host else host
    if port is not None and port != {"http": 80, "https": 443}[parsed.scheme]:
        host = f"{host}:{port}"
    return f"{parsed.scheme}://{host}"


class PlatformConfig(BaseModel):
    enabled: bool = False
    public_base_url: str = ""
    admin_base_url: str = ""
    trusted_proxies: tuple[str, ...] = ("127.0.0.1", "::1")
    session_ttl_days: int = Field(default=14, ge=1, le=365)
    brand_id: str = Field(default="default", pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    platform_name: str = Field(default="SHIYING全域创作平台", min_length=1, max_length=80)
    analysis_concurrency: int = Field(default=3, ge=1, le=32)
    upload_max_mb: int = Field(default=30, ge=1, le=200)
    analysis_provider_id: str = Field(default="", max_length=100)
    analysis_model: str = Field(default="", max_length=200)
    auto_assessment_surfaces: list[Literal["ecommerce", "canvas", "online", "assistant"]] = Field(default_factory=list, max_length=4)
    auto_assessment_daily: int = Field(default=0, ge=0, le=10_000)
    showcase_visibility: dict[Literal["assessment","audience","consumer","metrics_index","metrics_absolute","style"],bool] = Field(default_factory=dict)
    default_quotas: dict[str, int] = Field(default_factory=lambda: {
        "image_daily": 200, "video_daily": 20, "assessment_daily": 50,
    })

    @field_validator("default_quotas")
    @classmethod
    def validate_quotas(cls, values: dict[str, int]) -> dict[str, int]:
        if any(key not in {"image_daily", "video_daily", "assessment_daily"} or not 0 <= value <= 1_000_000
               for key, value in values.items()):
            raise ValueError("默认配额不正确")
        return values

    @field_validator("public_base_url", "admin_base_url")
    @classmethod
    def validate_public_origin(cls, value: str) -> str:
        if not value:
            return ""
        origin = normalize_origin(value)
        if not origin:
            raise ValueError("入口地址必须是 HTTP 或 HTTPS 源")
        return origin

    @field_validator("trusted_proxies")
    @classmethod
    def validate_proxy_addresses(cls, values: tuple[str, ...]) -> tuple[str, ...]:
        return tuple(dict.fromkeys(str(ip_address(value)) for value in values))

    @classmethod
    def load(cls, system_root: Path, *, server: bool) -> PlatformConfig:
        path = system_root / "platform.json"
        try:
            config = cls.model_validate_json(path.read_bytes())
        except FileNotFoundError:
            return cls(enabled=server)
        if "enabled" not in config.model_fields_set:
            config.enabled = server
        return config

    def save(self, system_root: Path) -> None:
        system_root.mkdir(parents=True, exist_ok=True)
        path = system_root / "platform.json"
        atomic_write_bytes(str(path), (self.model_dump_json(indent=2) + "\n").encode("utf-8"))
