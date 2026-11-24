"""按实际监听端口区分美工入口和管理入口，不信任客户端转发头。"""
from __future__ import annotations

from starlette.requests import HTTPConnection

from ..accounts import AccountIdentity, is_loopback_address
from ..runtime import RUNTIME_OPTIONS

ADMIN_SESSION_COOKIE = "shiying_admin_session"
ADMIN_PAGES = frozenset({
    "/static/admin-console.html", "/static/admin.html", "/static/api-settings.html",
    "/static/app-settings.html", "/static/login.html",
    "/static/asset-manager.html",  # 素材库由美工端和管理端共用，身份仍由各监听端口鉴权。
})


def request_surface(scope: dict) -> str:
    if RUNTIME_OPTIONS.mode != "server" or RUNTIME_OPTIONS.admin_port is None:
        return ""
    connection = scope.get("server")
    port = connection[1] if connection else None
    if port == RUNTIME_OPTIONS.admin_port:
        return "admin"
    if port == RUNTIME_OPTIONS.port:
        return "user"
    return ""


def local_management_identity(connection: HTTPConnection) -> AccountIdentity | None:
    if not RUNTIME_OPTIONS.local_management or request_surface(connection.scope) != "admin":
        return None
    if not connection.client or not is_loopback_address(connection.client.host):
        return None
    if any(k == "forwarded" or k.startswith("x-forwarded-") for k in connection.headers):
        return None
    try:
        host = connection.url.hostname or ""
        if not is_loopback_address(host) or connection.url.port != RUNTIME_OPTIONS.admin_port:
            return None
        origin = connection.headers.get("origin")
        scheme = {"ws":"http","wss":"https"}.get(connection.url.scheme,connection.url.scheme)
        if origin is not None and origin != f"{scheme}://{connection.url.netloc}":
            return None
    except ValueError:
        return None
    return AccountIdentity("admin", "本机开发工作区", "admin", "")


def surface_metadata(scope: dict, admin_base_url: str = "") -> dict:
    return {
        "surface": request_surface(scope),
        "admin_port": RUNTIME_OPTIONS.admin_port,
        "admin_base_url": admin_base_url,
    }
