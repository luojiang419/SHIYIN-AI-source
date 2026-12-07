"""LR 拍摄中心连接、归档搜索与媒体读取。"""

import asyncio
import base64
from io import BytesIO
from ipaddress import IPv4Address
import json
from pathlib import Path, PureWindowsPath
from select import select
import socket
from threading import Lock
from time import monotonic
from urllib.parse import parse_qsl, quote, urlencode, urlsplit
from uuid import uuid4

import httpx
import psutil
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response, StreamingResponse
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, IPvAnyAddress

from .data_layout import atomic_write_json
from .paths import APP_PATHS
from .secrets import default_secret_protector
from .yizhi_library import require_configuration_access


router = APIRouter(prefix="/api/lr-gallery")
SOURCES_PATH = APP_PATHS.data_root / "config" / "lr-gallery.json"
SOURCES_LOCK = Lock()
PROTOCOL = "framekeep-shooting-hub/1"
GALLERY = "/api/mobile/gallery"
ARCHIVE_MEDIA = "/api/mobile/gallery-media"
MEDIA_HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
WEB_IMAGES = {".jpg", ".jpeg", ".png", ".webp"}


class GalleryConnection(BaseModel):
    ip: IPvAnyAddress
    port: int = Field(ge=1, le=65535)
    code: str = Field(min_length=1, max_length=256)
    name: str = Field(default="", max_length=120)


def load_sources():
    try:
        return json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []


def public_source(source):
    return {key: source[key] for key in ("id", "name", "ip", "port")}


def client_for(ip, port, code):
    url = httpx.URL(scheme="http", host=str(ip), port=port)
    return httpx.AsyncClient(base_url=url, timeout=10, trust_env=False,
                             headers={"Authorization": "Bearer " + quote(code, safe="-_.!~*'()")})


def saved_client(source):
    code = default_secret_protector().unprotect(base64.b64decode(source["code"]))
    return client_for(source["ip"], source["port"], code)


def check_response(response, *, media=False):
    if response.status_code in {401, 403}:
        raise HTTPException(403, "LR 连接码无效，请在数据库设置中更新")
    if response.status_code == 409:
        raise HTTPException(409, "LR 服务身份已变更，请重新连接")
    if response.status_code == 404:
        if media:
            raise HTTPException(404, "归档文件不可用")
        raise HTTPException(409, "该 LR 服务端版本尚未支持画布图库接口")
    response.raise_for_status()


async def read_json(client, path, **params):
    try:
        response = await client.get(path, params=params)
        check_response(response)
        return response.json()
    except httpx.TimeoutException:
        raise HTTPException(504, "连接 LR 超时，请检查服务状态") from None
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "无法读取 LR 数据，请检查地址和服务状态") from None


@router.get("/sources")
def list_sources():
    return {"sources": [public_source(source) for source in load_sources()]}


@router.post("/sources", dependencies=[Depends(require_configuration_access)])
async def save_source(connection: GalleryConnection):
    async with client_for(connection.ip, connection.port, connection.code) as client:
        identity = await read_json(client, "/api/hub/identity")
        center = identity.get("id")
        if not center or (await read_json(client, GALLERY, center=center)).get("center") != center:
            raise HTTPException(502, "LR 服务身份无效")
    code = base64.b64encode(default_secret_protector().protect(connection.code)).decode("ascii")
    ip = str(connection.ip)
    with SOURCES_LOCK:
        sources = load_sources()
        source = next((item for item in sources if item["center"] == center), None)
        if source is None:
            source = {"id": uuid4().hex, "center": center}
            sources.append(source)
        source.update(ip=ip, port=connection.port, name=connection.name.strip() or identity.get("name") or "LR",
                      code=code)
        atomic_write_json(SOURCES_PATH, sources)
    return {"source": public_source(source)}


@router.delete("/sources/{source_id}", dependencies=[Depends(require_configuration_access)])
def delete_source(source_id: str):
    with SOURCES_LOCK:
        sources = [source for source in load_sources() if source["id"] != source_id]
        atomic_write_json(SOURCES_PATH, sources)
    return {"sources": [public_source(source) for source in sources]}


@router.get("/discovery", dependencies=[Depends(require_configuration_access)])
def discover_devices():
    devices, sockets = {}, []
    stats = psutil.net_if_stats()
    query = json.dumps({"protocol": PROTOCOL, "type": "discover"}).encode()
    try:
        for name, addresses in psutil.net_if_addrs().items():
            if name not in stats or not stats[name].isup:
                continue
            for address in addresses:
                if address.family != socket.AF_INET:
                    continue
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                try:
                    sock.bind((address.address, 0))
                    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(address.address))
                    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
                    sock.sendto(query, ("239.255.87.66", 48766))
                except OSError:
                    sock.close()
                    continue
                sockets.append(sock)
        deadline = monotonic() + 1.5
        while sockets and (remaining := deadline - monotonic()) > 0:
            ready, _, _ = select(sockets, [], [], remaining)
            for sock in ready:
                try:
                    packet, (ip, _) = sock.recvfrom(4096)
                    device = json.loads(packet)
                except OSError:
                    sockets.remove(sock)
                    sock.close()
                    continue
                except ValueError:
                    continue
                if not isinstance(device, dict) or device.get("protocol") != PROTOCOL:
                    continue
                port = device.get("port")
                if type(port) is int and 1 <= port <= 65535:
                    devices[ip, port] = {"id": str(device.get("id", "")), "ip": ip, "port": port,
                                         "name": str(device.get("name") or "LR")}
    finally:
        for sock in sockets:
            sock.close()
    return {"devices": sorted(devices.values(), key=lambda device: (device["name"], device["ip"], device["port"]))}


def search_row(source, row):
    name = row["name"]
    if row.get("root"):
        params = {"root": row["root"], "file": row["relative"]}
    else:
        params = dict(parse_qsl(urlsplit(row["jpgUrl"]).query))
    url = f'/api/lr-gallery/media/{source["id"]}/{quote(name, safe="")}?{urlencode(params)}'
    kind = row.get("kind", "image")
    return {"id": row["id"], "name": name, "kind": kind, "url": url,
            "thumbnail": url + "&thumbnail=true" if kind == "image" else "",
            "source": " / ".join(filter(None, (source["name"], row.get("folder"), row.get("sku"))))}


@router.get("/search")
async def search(q: str = Query(min_length=1, max_length=250), cursor: str | None = None):
    sources = load_sources()
    try:
        offsets = json.loads(cursor) if cursor else {source["id"]: 0 for source in sources}
        if not isinstance(offsets, dict) or any(type(offset) is not int or offset < 0 for offset in offsets.values()):
            raise ValueError
    except ValueError:
        raise HTTPException(422, "搜索分页无效") from None

    async def read_source(source):
        try:
            async with saved_client(source) as client:
                data = await read_json(client, GALLERY, q=q, cursor=offsets[source["id"]], center=source["center"])
            return ([search_row(source, row) for row in data["rows"]],
                    int(data["next_cursor"]) if data["has_more"] else None, "")
        except HTTPException as error:
            return [], None, f'{source["name"]}：{error.detail}'

    active = [source for source in sources if source["id"] in offsets]
    results = await asyncio.gather(*(read_source(source) for source in active))
    rows, next_offsets, errors = [], {}, []
    for source, (items, next_offset, error) in zip(active, results):
        rows.extend(items)
        if next_offset is not None:
            next_offsets[source["id"]] = next_offset
        if error:
            errors.append(error)
    return {"rows": rows, "next_cursor": json.dumps(next_offsets) if next_offsets else None,
            "errors": errors, "configured": bool(sources)}


def local_share_response(target, *, thumbnail):
    try:
        share = PureWindowsPath(target["share"])
        IPv4Address(share.drive[2:].split("\\", 1)[0])
        relative = PureWindowsPath(target["relative"])
        if not share.drive.startswith("\\\\") or relative.anchor or ".." in relative.parts or ":" in str(relative):
            raise ValueError
        base = Path(share).resolve(strict=True)
        path = (base / Path(relative)).resolve(strict=True)
        if not path.is_relative_to(base) or not path.is_file():
            raise FileNotFoundError
        if target["kind"] == "image" and (thumbnail or path.suffix.lower() not in WEB_IMAGES):
            with Image.open(path) as image:
                image.draft("RGB", (360, 360) if thumbnail else (1800, 1800))
                image.thumbnail((360, 360) if thumbnail else (1800, 1800))
                data = BytesIO()
                ImageOps.exif_transpose(image).convert("RGB").save(data, format="JPEG", quality=85)
                return Response(data.getvalue(), media_type="image/jpeg", headers=MEDIA_HEADERS)
        return FileResponse(path, headers=MEDIA_HEADERS, media_type=None)
    except (KeyError, OSError, ValueError):
        raise HTTPException(404, "本机无法读取 NAS 归档文件，请检查共享连接和访问权限") from None


@router.get("/media/{source_id}/{filename}")
async def media(request: Request, source_id: str, filename: str, root: str = "", file: str = "",
                device: str = "", id: str = "", thumbnail: bool = False):
    source = next((item for item in load_sources() if item["id"] == source_id), None)
    if source is None:
        raise HTTPException(404, "数据库连接已移除")
    client = saved_client(source)
    params = {"center": source["center"]}
    if root:
        endpoint = ARCHIVE_MEDIA
        params.update(root=root, file=file, thumbnail=int(thumbnail))
    else:
        endpoint = "/api/mobile/image"
        params.update(device=device, id=id)
    headers = {"Range": request.headers["range"]} if "range" in request.headers else {}
    streaming = False
    try:
        response = await client.send(client.build_request("GET", endpoint, params=params, headers=headers), stream=True)
        if response.status_code != 416:
            check_response(response, media=True)
        if root and response.headers.get("content-type", "").startswith("application/json"):
            await response.aread()
            return await run_in_threadpool(local_share_response, response.json(), thumbnail=thumbnail)
        streaming = True
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "无法读取 LR 归档文件") from None
    finally:
        if not streaming:
            await client.aclose()

    async def blocks():
        try:
            async for block in response.aiter_raw():
                yield block
        finally:
            await response.aclose()
            await client.aclose()

    forwarded = {name: response.headers[name] for name in
                 ("content-type", "content-length", "content-range", "accept-ranges") if name in response.headers}
    return StreamingResponse(blocks(), status_code=response.status_code, headers={**MEDIA_HEADERS, **forwarded})
