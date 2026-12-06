"""YIZHI 目录读取与局域网设备发现。"""

import json
from ipaddress import IPv4Interface
from select import select
import socket
from time import monotonic
from urllib.parse import urljoin, urlsplit

import httpx
import psutil
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, IPvAnyAddress


router = APIRouter(prefix="/api/yizhi-library")
DISCOVERY_PORT = 41234
DISCOVERY_REQUEST = b"YIZHI_DISCOVER_V1"


class CatalogConnection(BaseModel):
    ip: IPvAnyAddress
    port: int = Field(ge=1, le=65535)
    code: str = Field(pattern=r"^[0-9]{6}$")


def image_address(base_url: str, value: str) -> str:
    address = urljoin(base_url, value)
    parsed = urlsplit(address)
    if not value or parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("图库图片需要可直接访问的 HTTP 地址")
    return address


@router.post("/catalog")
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
                    "imageUrl": image_url,
                    "thumbnailUrl": image_address(base_url, item.get("thumbnailUrl") or image),
                })
            collections.append({
                "id": str(collection["id"]),
                "name": str(collection["name"]),
                "items": items,
            })
        return {
            "name": catalog.get("name") or catalog.get("deviceName") or "",
            "revision": catalog["revision"],
            "collections": collections,
        }
    except (ValueError, TypeError, KeyError, AttributeError):
        raise HTTPException(502, "YIZHI 返回的目录或图片地址格式无效") from None


@router.get("/discovery")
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
