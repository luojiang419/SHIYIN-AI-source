"""AI片场协作测试只使用临时数据，验证权限、回滚与控制队列。"""
import json
from pathlib import Path
from types import SimpleNamespace
import struct

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
import pytest

from canvas_core.ai_set_service import install_ai_set


@pytest.fixture
def service(tmp_path):
    app = FastAPI()

    @app.middleware("http")
    async def auth(request, call_next):
        if not request.headers.get("x-owner"):
            return JSONResponse({"detail": "login required"}, status_code=401)
        return await call_next(request)

    def identity(request):
        return SimpleNamespace(account_id=request.headers["x-owner"])

    web = Path(__file__).resolve().parents[1] / "static"
    install_ai_set(app, {"APP_PATHS": SimpleNamespace(data_root=tmp_path, web_root=web), "request_identity": identity})
    return TestClient(app)


def project():
    return {"version": 1, "name": "测试片场", "duration": 10, "objects": [], "shots": [], "scenes": [], "script": []}


def test_versions_are_isolated_and_original_can_be_restored(service):
    a, b = {"x-owner": "a"}, {"x-owner": "b"}
    url = "/api/ai-set/workspaces/node1/versions"
    saved = service.post(url, headers=a, json={"name": "原始", "project": project()})
    assert saved.status_code == 200
    version = saved.json()["id"]
    assert service.get(url + "/" + version, headers=a).json()["project"] == project()
    assert service.get(url + "/" + version, headers=b).status_code == 404
    assert service.get(url, headers=b).json()["versions"] == []
    assert service.get(url).status_code == 401


def test_view_link_does_not_allow_control_and_revocation_is_immediate(service):
    headers = {"x-owner": "a"}
    r = service.post("/api/ai-set/workspaces/n/links", headers=headers, json={"project": project(), "role": "view", "hours": 1})
    link = r.json()
    base = link["url"].rsplit("/", 1)[0]
    assert service.get(base + "/state").status_code == 200
    assert service.get(base + "/page").status_code == 200
    assert service.get(base + "/runtime.js").status_code == 200
    assert service.post(base + "/commands", json={"command": "play"}).status_code == 403
    assert service.get(base + "/../../api/ai-set/capabilities").status_code != 200
    assert service.delete("/api/ai-set/workspaces/n/links/" + link["id"], headers={"x-owner": "b"}).status_code == 200
    assert service.get(base + "/state").status_code == 200
    service.delete("/api/ai-set/workspaces/n/links/" + link["id"], headers=headers)
    assert service.get(base + "/state").status_code == 410


def test_phone_commands_are_ordered_acknowledged_and_bounded(service):
    headers = {"x-owner": "a"}
    service.put("/api/ai-set/workspaces/n", headers=headers, json={"project": project()})
    link = service.post("/api/ai-set/workspaces/n/links", headers=headers, json={"project": project(), "role": "control"}).json()
    base = link["url"].rsplit("/", 1)[0]
    for command, value in [("play", None), ("seek", 3), ("pause", None)]:
        assert service.post(base + "/commands", json={"command": command, "value": value}).status_code == 200
    live = "/api/ai-set/workspaces/n/live"
    response = service.post(live, headers=headers, json={"time": 0, "ack": {}}).json()
    assert [x["command"] for x in response["commands"]] == ["play", "seek", "pause"]
    response = service.post(live, headers=headers, json={"time": 3, "ack": {link["id"]: 3}}).json()
    assert response["commands"] == []
    assert service.get(base + "/state").json()["live"]["time"] == 3
    assert service.post(base + "/commands", json={"command": "delete"}).status_code == 422
    assert service.post(base + "/commands", json={"command": "view", "value": {"position": [0, 0, 0]}}).status_code == 422
    for _ in range(64):
        assert service.post(base + "/commands", json={"command": "play"}).status_code == 200
    assert service.post(base + "/commands", json={"command": "play"}).status_code == 429


def test_model_assets_are_account_isolated_and_shares_only_expose_referenced_models(service):
    data = json.dumps({"asset": {"version": "2.0"}}).encode()
    data += b" " * (-len(data) % 4)
    glb = b"glTF" + struct.pack("<II", 2, 20 + len(data)) + struct.pack("<II", len(data), 0x4E4F534A) + data
    result = service.post("/api/ai-set/assets", headers={"x-owner": "a"}, content=glb)
    assert result.status_code == 200
    url = result.json()["url"]
    assert service.get(url, headers={"x-owner": "a"}).content == glb
    assert service.get(url, headers={"x-owner": "b"}).status_code == 404
    p = project()
    p["objects"] = [{"id": "m", "kind": "model", "assetUrl": url}]
    link = service.post("/api/ai-set/workspaces/n/links", headers={"x-owner": "a"}, json={"project": p}).json()
    base = link["url"].rsplit("/", 1)[0]
    assert service.get(base + "/asset/" + url.rsplit("/", 1)[-1]).content == glb
    assert service.get(base + "/asset/" + "0" * 64 + ".glb").status_code == 404


def test_invalid_projects_and_map_bounds_do_not_write(service):
    a = {"x-owner": "a"}
    assert service.post("/api/ai-set/maps", headers=a, json={"lat": 100, "lon": 1}).status_code == 422
    assert service.post("/api/ai-set/maps", headers=a, json={"lat": 1, "lon": 1, "radius": 10000}).status_code == 422
    assert service.post("/api/ai-set/workspaces/n/versions", headers=a, json={"project": {"version": 3}}).status_code == 422
    assert service.get("/ai-set/public/guess/state").status_code == 404
    assert service.post("/api/ai-set/assets", headers=a, content=b"invalid").status_code == 422
