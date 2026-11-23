from __future__ import annotations

import ipaddress
import os
import re
import ssl
import time
from pathlib import Path
from urllib.parse import quote, urlsplit

import httpx


class PlatformError(RuntimeError):
    pass


def read_secret(path: str) -> str:
    with Path(path).expanduser().open(encoding="utf-8-sig") as handle:
        value=handle.read(8193).strip()
    if not 1<=len(value)<=8192:
        raise PlatformError("密钥文件为空或长度超出限制")
    return value


def safe_origin(value: str) -> str:
    url=urlsplit(value.strip())
    if not url.hostname or url.path not in ("","/") or url.username or url.password or url.query or url.fragment:
        raise PlatformError("请将 SHIYING_BASE_URL 设置为站点源")
    try:
        local=ipaddress.ip_address(url.hostname).is_loopback
    except ValueError:
        local=url.hostname=="localhost"
    if url.scheme!="https" and not (url.scheme=="http" and local):
        raise PlatformError("远端平台必须使用 HTTPS")
    return f"{url.scheme}://{url.netloc}"


class PlatformClient:
    def __init__(self) -> None:
        origin=safe_origin(os.environ.get("SHIYING_BASE_URL",""))
        raw=os.environ.get("SHIYING_TOKEN","").strip()
        path=os.environ.get("SHIYING_TOKEN_FILE") or str(Path.home()/".shiying"/"token")
        token=raw or read_secret(path)
        if not re.fullmatch(r"shy_pat_[A-Z2-7]{52}",token):
            raise PlatformError("平台访问令牌格式无效")
        ca_file=os.environ.get("SHIYING_CA_FILE")
        verify=ssl.create_default_context(cafile=ca_file) if ca_file else True
        self.http=httpx.Client(base_url=origin,headers={"Authorization":"Bearer "+token},
                              timeout=httpx.Timeout(40,connect=8),follow_redirects=False,verify=verify,trust_env=False)

    def request(self,method:str,path:str,**kwargs) -> dict:
        if not path.startswith("/") or path.startswith("//"):
            raise PlatformError("平台接口路径无效")
        times=3 if method=="GET" else 1
        for attempt in range(times):
            try:
                response=self.http.request(method,"/api/agent/v1"+path,**kwargs)
                if response.status_code in {502,503,504} and attempt+1<times:
                    time.sleep(.2*(attempt+1))
                    continue
            except httpx.RequestError as exc:
                if attempt+1<times:
                    time.sleep(.2*(attempt+1))
                    continue
                raise PlatformError("无法连接 SHIYING 平台") from exc
            try:
                value=response.json()
            except ValueError as exc:
                raise PlatformError(f"平台未返回可解析结果，状态 {response.status_code}") from exc
            if response.is_error or value.get("ok") is False:
                detail=value.get("error") or {}
                message=detail.get("message") or f"平台请求失败，状态 {response.status_code}"
                hint=detail.get("hint")
                raise PlatformError(f"{message}（{hint}）" if hint else message)
            return value
        raise PlatformError("平台请求重试后仍未成功")

    def account(self,value:str) -> str:
        if value=="admin" or re.fullmatch(r"[a-f0-9]{32}",value):
            return value
        data=self.request("GET","/users",params={"q":value,"limit":100})["data"]["items"]
        matches=[item for item in data if value.casefold() in {item["account"].casefold(),item["display_name"].casefold()}]
        if len(matches)!=1:
            candidates="、".join(f"{item['display_name']} ({item['account']})" for item in matches[:8])
            raise PlatformError(f"账号名称存在多个候选：{candidates}" if matches else "没有找到匹配账号")
        return matches[0]["id"]


def part(value:str) -> str:
    return quote(str(value),safe="")
