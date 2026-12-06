"""YIZHI 目录读取与局域网设备发现。"""

import base64
import json
from ipaddress import IPv4Interface
from select import select
import socket
from threading import Lock
from time import monotonic
from urllib.parse import urljoin, urlsplit
from uuid import uuid4

import httpx
import psutil
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, IPvAnyAddress

from .data_layout import atomic_write_json
from .paths import APP_PATHS
from .secrets import default_secret_protector


router = APIRouter(prefix="/api/yizhi-library")
DISCOVERY_PORT = 41234
DISCOVERY_REQUEST = b"YIZHI_DISCOVER_V1"
SOURCES_PATH = APP_PATHS.data_root / "config" / "yizhi-library.json"
SOURCES_LOCK = Lock()


class CatalogConnection(BaseModel):
    ip: IPvAnyAddress
    port: int = Field(ge=1, le=65535)
    code: str = Field(pattern=r"^[0-9]{6}$")
    name: str = Field(default="", max_length=120)


def require_configuration_access(request: Request):
    if not request.state.account_identity.is_admin:
        raise HTTPException(403, "仅管理员可配置图库连接")


def load_sources():
    try:
        return json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []


def public_source(source):
    return {key: source[key] for key in ("id", "name", "ip", "port")}


@router.get("/sources")
def list_sources():
    return {"sources": [public_source(source) for source in load_sources()]}


@router.post("/sources", dependencies=[Depends(require_configuration_access)])
async def save_source(connection: CatalogConnection):
    catalog = await read_catalog(connection)
    code = base64.b64encode(default_secret_protector().protect(connection.code)).decode("ascii")
    ip = str(connection.ip)
    with SOURCES_LOCK:
        sources = load_sources()
        source = next((item for item in sources if (item["ip"], item["port"]) == (ip, connection.port)), None)
        if source is None:
            source = {"id": uuid4().hex, "ip": ip, "port": connection.port}
            sources.append(source)
        name = connection.name.strip() or catalog["name"] or source.get("name") or "YIZHI"
        source.update(name=name, code=code)
        atomic_write_json(SOURCES_PATH, sources)
    return {"source": public_source(source)}


@router.delete("/sources/{source_id}", dependencies=[Depends(require_configuration_access)])
def delete_source(source_id: str):
    with SOURCES_LOCK:
        sources = [source for source in load_sources() if source["id"] != source_id]
        atomic_write_json(SOURCES_PATH, sources)
    return {"sources": [public_source(source) for source in sources]}


@router.get("/catalog/{source_id}")
async def read_saved_catalog(source_id: str):
    source = next((item for item in load_sources() if item["id"] == source_id), None)
    if source is None:
        raise HTTPException(404, "图库连接已移除")
    code = default_secret_protector().unprotect(base64.b64decode(source["code"]))
    return await read_catalog(CatalogConnection(ip=source["ip"], port=source["port"], code=code))


def image_address(base_url: str, value: str) -> str:
    address = urljoin(base_url, value)
    parsed = urlsplit(address)
    if not value or parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("图库图片需要可直接访问的 HTTP 地址")
    return address


async def read_catalog(connection: CatalogConnection):
    base_url = str(httpx.URL(scheme="http", host=str(connection.ip), port=connection.port))
    try:
        async with httpx.AsyncClient(timeout=12, trust_env=False) as client:
            response = await client.get(
                base_url + "/api/library/v1/catalog", params={"code": connection.code}
            )
        if response.status_code in {401, 403}:
            raise HTTPException(403, "YIZHI 连接码无效，请重新输入")
        response.raise_for_status()
    except httpx.TimeoutException:
        raise HTTPException(504, "连接 YIZHI 超时，请检查地址和服务状态") from None
    except httpx.HTTPError:
        raise HTTPException(502, "无法读取 YIZHI 目录，请检查地址和服务状态") from None

    try:
        catalog = response.json()
        collections = []
        for collection in catalog["collections"]:
            items = []
            for item in collection["items"]:
                image = item["imageUrl"] or item.get("thumbnailUrl")
                if not image:
                    continue
                image_url = image_address(base_url, image)
                items.append({
                    "id": str(item["id"]),
                    "name": str(item["name"]),
                    "category": str(item.get("分类") or item.get("category") or item.get("分区") or "").strip(),
                    "imageUrl": image_url,
                    "thumbnailUrl": image_address(base_url, item.get("thumbnailUrl") or image),
                    "source": str(item.get("来源") or item.get("source") or "").strip(),
                    "tags": item.get("标签") or item.get("tags") or [],
                    "searchText": " ".join(str(item[key]) for key in ("检索", "关键词", "search", "promptZh", "promptEn") if item.get(key)),
                })
            collections.append({
                "id": str(collection["id"]),
                "name": str(collection["name"]),
                "categories": [str(name).strip() for name in collection.get("categories", []) if str(name).strip()],
                "items": items,
            })
        return {
            "name": catalog.get("name") or catalog.get("deviceName") or "",
            "revision": catalog["revision"],
            "collections": collections,
        }
    except (ValueError, TypeError, KeyError, AttributeError):
        raise HTTPException(502, "YIZHI 返回的目录或图片地址格式无效") from None


@router.get("/discovery", dependencies=[Depends(require_configuration_access)])
def discover_devices():
    devices = {}
    sockets = []
    interface_stats = psutil.net_if_stats()
    try:
        for name, addresses in psutil.net_if_addrs().items():
            if name not in interface_stats or not interface_stats[name].isup:
                continue
            for addr in addresses:
                if addr.family != socket.AF_INET or not addr.netmask:
                    continue
                interface = IPv4Interface(f"{addr.address}/{addr.netmask}")
                if interface.ip.is_loopback or interface.ip.is_link_local or interface.network.prefixlen >= 31:
                    continue
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                try:
                    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                    sock.bind((addr.address, 0))
                    sock.sendto(DISCOVERY_REQUEST, (str(interface.network.broadcast_address), DISCOVERY_PORT))
                except OSError:
                    sock.close()
                    continue
                sockets.append(sock)

        deadline = monotonic() + 1.5
        while sockets and (remaining := deadline - monotonic()) > 0:
            ready, _, _ = select(sockets, [], [], remaining)
            for sock in ready:
                try:
                    packet, (ip, _) = sock.recvfrom(2048)
                    device = json.loads(packet)
                except OSError:
                    sockets.remove(sock)
                    sock.close()
                    continue
                except (UnicodeError, ValueError):
                    continue
                if not isinstance(device, dict) or device.get("type") != "yizhi-library-v1":
                    continue
                port = device.get("port")
                if type(port) is int and 1 <= port <= 65535:
                    devices[ip, port] = {"ip": ip, "port": port, "name": str(device.get("name") or "YIZHI")}
    finally:
        for sock in sockets:
            sock.close()
    return {"devices": sorted(devices.values(), key=lambda device: (device["name"], device["ip"], device["port"]))}
