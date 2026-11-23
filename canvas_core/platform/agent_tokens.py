from __future__ import annotations

import base64
import hashlib
import re
import secrets
import uuid
from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException, Request
from pydantic import Field

from ..accounts import AccountIdentity, AccountStore, now_ms
from .setup import RegistrationLimiter
from .style_schema import Structured


TOKEN_PREFIX="shy_pat_"
TOKEN_FORMAT=re.compile(r"shy_pat_[A-Z2-7]{52}")
SCOPES=frozenset({
    "users:read","users:write","assets:read","assets:write","assets:review","styles:read","styles:write",
    "viral:read","viral:write","assessments:read","assessments:run","works:read","feedback:write",
    "showcase:write","providers:read","providers:write","settings:write","usage:read","audit:read","jobs:read",
})
READ_ONLY=frozenset(scope for scope in SCOPES if scope.endswith(":read"))
CONTENT=READ_ONLY|{"assets:write","assets:review","styles:write","viral:write",
                   "feedback:write","showcase:write","assessments:run"}


class TokenCreate(Structured):
    name: str = Field(min_length=1,max_length=80)
    days: Literal[30,90,180,0] = 90
    scopes: list[str] = Field(min_length=1,max_length=len(SCOPES))


@dataclass(frozen=True)
class AgentPrincipal:
    id: str
    name: str
    prefix: str
    owner: AccountIdentity
    scopes: frozenset[str]
    expires_at: int | None

    @property
    def actor(self) -> str:
        return f"token:{self.id}"


class AgentTokens:
    def __init__(self, accounts: AccountStore) -> None:
        self.accounts=accounts
        self.requests=RegistrationLimiter(120,60)
        self.uploads=RegistrationLimiter(10,60)
        self.attempts=RegistrationLimiter(240,60)

    def create(self,actor:AccountIdentity,value:TokenCreate) -> dict:
        if not actor.is_admin:
            raise HTTPException(403,"只有管理员可以签发令牌")
        invalid=set(value.scopes)-SCOPES
        if invalid:
            raise HTTPException(400,"令牌包含未支持的权限范围")
        token=TOKEN_PREFIX+base64.b32encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")
        identity=uuid.uuid4().hex
        timestamp=now_ms()
        expiration=timestamp+value.days*86_400_000 if value.days else None
        with self.accounts.connect() as db:
            db.execute(
                "INSERT INTO agent_tokens(id,account_id,name,token_hash,prefix,scopes,expires_at,created_at) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (identity,actor.account_id,value.name,_digest(token),token[:13]," ".join(sorted(set(value.scopes))),
                 expiration,timestamp),
            )
        return {"id":identity,"token":token,"prefix":token[:13],"expires_at":expiration}

    def list(self, account_id: str | None = None) -> list[dict]:
        with self.accounts.connect() as db:
            rows=db.execute("SELECT id,account_id,name,prefix,scopes,expires_at,last_used_at,last_used_ip,revoked_at,created_at "
                            "FROM agent_tokens WHERE (? IS NULL OR account_id=?) ORDER BY created_at DESC LIMIT 200",
                            (account_id,account_id)).fetchall()
        return [{**dict(row),"scopes":row["scopes"].split()} for row in rows]

    def revoke(self,identity:str,account_id:str) -> None:
        with self.accounts.connect() as db:
            if not db.execute("UPDATE agent_tokens SET revoked_at=coalesce(revoked_at,?) WHERE id=? AND account_id=?",
                              (now_ms(),identity,account_id)).rowcount:
                raise HTTPException(404,"访问令牌不存在")

    def authenticate(self,request:Request,address:str) -> AgentPrincipal:
        _rate(self.attempts,address)
        headers=request.headers.getlist("authorization")
        scheme,_,value=headers[0].partition(" ") if len(headers)==1 else ("","","")
        if scheme.lower()!="bearer" or not TOKEN_FORMAT.fullmatch(value):
            raise HTTPException(401,"请提供平台个人访问令牌")
        timestamp=now_ms()
        with self.accounts.connect() as db:
            row=db.execute("SELECT * FROM agent_tokens WHERE token_hash=? AND revoked_at IS NULL "
                           "AND (expires_at IS NULL OR expires_at>?)",(_digest(value),timestamp)).fetchone()
            if not row:
                raise HTTPException(401,"访问令牌无效、已吊销或已过期")
            account=db.execute("SELECT * FROM accounts WHERE id=? AND role='admin' AND disabled=0 AND deleted_at IS NULL",
                               (row["account_id"],)).fetchone()
            if not account:
                raise HTTPException(401,"令牌签发者已停用或没有管理员权限")
            principal=AgentPrincipal(row["id"],row["name"],row["prefix"],AccountIdentity.from_row(account),
                                     frozenset(row["scopes"].split()),row["expires_at"])
            request.state.agent_principal=principal
            request.state.account_identity=principal.owner
            _rate(self.requests,row["id"])
            if timestamp-(row["last_used_at"] or 0)>30_000 or row["last_used_ip"]!=address:
                db.execute("UPDATE agent_tokens SET last_used_at=?,last_used_ip=? WHERE id=?",
                           (timestamp,address[:64],row["id"]))
        return principal

    def check_upload(self,identity:str) -> None:
        _rate(self.uploads,identity)


def _digest(token:str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _rate(limiter:RegistrationLimiter,key:str) -> None:
    try:
        limiter.check_and_record(key)
    except HTTPException as exc:
        raise HTTPException(429,"智能体请求过于频繁，请稍后再试",headers=exc.headers) from exc
