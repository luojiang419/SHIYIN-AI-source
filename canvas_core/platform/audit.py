from __future__ import annotations

import json

from starlette.requests import Request

from ..accounts import AccountIdentity, now_ms
from .store import PlatformStore


class AuditLog:
    retention_days = 180
    auth_paths = frozenset({"/api/account/login", "/api/account/register", "/api/account/logout"})
    allowed_params = frozenset({
        "account_id", "job_id", "asset_id", "template_id", "style_id", "case_id", "assessment_id",
        "showcase_id", "model_id", "feedback_id",
    })

    def __init__(self, store: PlatformStore, *, brand_id: str = "default") -> None:
        self.store = store
        self.brand_id = brand_id

    def record_request(self, request: Request, status: int, address: str) -> None:
        agent = getattr(request.state,"agent_principal",None)
        if not agent and request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
            return
        identity = getattr(request.state, "audit_identity", None) or getattr(request.state, "account_identity", None)
        path = request.url.path.rstrip("/")
        if not agent and path not in self.auth_paths and (not isinstance(identity, AccountIdentity) or not identity.is_admin):
            return
        route = getattr(request.scope.get("route"), "path", None)
        action = f"{request.method} {route or (path if path in self.auth_paths else '<未匹配路由>')}"
        detail = {key: str(value)[:200] for key, value in request.path_params.items() if key in self.allowed_params}
        self.record(
            agent.actor if agent else f"account:{identity.account_id}" if identity else "anonymous", action,
            actor_name=agent.name if agent else identity.account if identity else None, address=address, status=status, detail=detail,
        )

    def record(self, actor: str, action: str, *, actor_name: str | None = None,
               address: str = "", status: int = 200, detail: dict | None = None) -> None:
        safe = {key: str(value)[:200] for key, value in (detail or {}).items() if key in self.allowed_params}
        with self.store.write() as db:
            db.execute(
                "INSERT INTO audit_events(brand_id,actor,actor_name,ip,action,target,status,detail_json,created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (self.brand_id, actor, actor_name, address[:120], action, next(iter(safe.values()), None), status,
                 json.dumps(safe, ensure_ascii=False), now_ms()),
            )

    def list(self, *, actor: str = "", action: str = "", since: int = 0,
             until: int = 253402300799999, cursor: int = 0, limit: int = 100) -> dict:
        with self.store.read() as db:
            rows = db.execute(
                "SELECT * FROM audit_events WHERE brand_id=? AND created_at>=? AND created_at<? "
                "AND (?='' OR actor=?) AND (?='' OR instr(action,?)>0) AND (?=0 OR id<?) ORDER BY id DESC LIMIT ?",
                (self.brand_id, since, until, actor, actor, action, action, cursor, cursor, limit + 1),
            ).fetchall()
        items = [dict(row) for row in rows[:limit]]
        for item in items:
            item["detail"] = json.loads(item.pop("detail_json"))
        return {"items": items, "next_cursor": items[-1]["id"] if len(rows) > limit else None}

    def prune(self) -> int:
        cutoff = now_ms() - self.retention_days * 86_400_000
        with self.store.write() as db:
            return db.execute("DELETE FROM audit_events WHERE created_at<?", (cutoff,)).rowcount
