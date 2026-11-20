"""按实际监听端口区分美工入口和管理入口，不信任客户端转发头。"""
from __future__ import annotations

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


def surface_metadata(scope: dict, admin_base_url: str = "") -> dict:
    return {
        "surface": request_surface(scope),
        "admin_port": RUNTIME_OPTIONS.admin_port,
        "admin_base_url": admin_base_url,
    }
