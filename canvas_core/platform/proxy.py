from __future__ import annotations

from ipaddress import ip_address

from starlette.requests import HTTPConnection

from ..accounts import is_loopback_address
from .config import PlatformConfig, normalize_origin
from .surfaces import request_surface


def canonical_ip(value: str) -> str:
    try:
        address = ip_address(value.strip())
    except ValueError:
        return ""
    return str(getattr(address, "ipv4_mapped", None) or address)


class ClientConnection:
    def __init__(self, config: PlatformConfig, *, server: bool) -> None:
        self.server = server
        self.public_origin = config.public_base_url
        self.admin_origin = config.admin_base_url
        self.trusted = frozenset(canonical_ip(value) for value in config.trusted_proxies)

    @staticmethod
    def peer(request: HTTPConnection) -> str:
        return str(request.client.host if request.client else "")

    def from_trusted_proxy(self, request: HTTPConnection) -> bool:
        return self.server and canonical_ip(self.peer(request)) in self.trusted

    def client_ip(self, request: HTTPConnection) -> str:
        peer = self.peer(request)
        if self.from_trusted_proxy(request):
            chain = ",".join(request.headers.getlist("x-forwarded-for"))
            for raw_address in reversed(chain.split(",")):
                address = canonical_ip(raw_address)
                if not address:
                    break
                if address not in self.trusted:
                    return address
        return peer

    def client_scheme(self, request: HTTPConnection) -> str:
        if self.from_trusted_proxy(request):
            schemes = request.headers.getlist("x-forwarded-proto")
            if len(schemes) == 1 and schemes[0].strip() in ("http", "https"):
                return schemes[0].strip()
        return {"ws": "http", "wss": "https"}.get(request.url.scheme, request.url.scheme)

    def is_local_request(self, request: HTTPConnection) -> bool:
        if self.from_trusted_proxy(request) and any(
            header in request.headers
            for header in ("x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "forwarded")
        ):
            return False
        return is_loopback_address(self.peer(request))

    def origin_allowed(self, request: HTTPConnection) -> bool:
        origins = request.headers.getlist("origin")
        if len(origins) != 1:
            return False
        origin = normalize_origin(origins[0])
        local = normalize_origin(f"{self.client_scheme(request)}://{request.url.netloc}")
        configured = self.admin_origin if request_surface(request.scope) == "admin" else self.public_origin
        return bool(origin and origin in (local, configured))


SERVER_UNAVAILABLE_PREFIXES = (
    "/api/codex", "/api/canvas-bridges", "/api/kling-web", "/api/update-", "/api/check-update",
    "/api/personal-preferences/quick-save", "/api/personal-preferences/select-directory",
    "/api/app-settings/quick-save", "/api/app-settings/select-", "/api/lookbook/skills/install",
    "/api/kling-cli/login-open",
)

SERVER_ADMIN_PREFIXES = (
    "/api/local-assets", "/api/shared-folders", "/api/kling-cli",
    "/api/depth/status", "/api/depth/install", "/api/dwpose/status",
    "/api/person-depth/component", "/api/video-depth/runtime",
)


def server_endpoint_unavailable(path: str) -> bool:
    return path.startswith(SERVER_UNAVAILABLE_PREFIXES) or (
        path.startswith(("/api/works/", "/api/canvas-assets/")) and path.endswith("/reveal")
    )
