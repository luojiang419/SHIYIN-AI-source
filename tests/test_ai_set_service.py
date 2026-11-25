"""AI片场协作测试只使用临时数据，验证权限、回滚与控制队列。"""
import json
import asyncio
from pathlib import Path
from types import SimpleNamespace
import struct

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
import pytest
from pydantic import BaseModel, Field, ValidationError
from starlette.requests import Request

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


def stream_app(tmp_path, llm, request_type=None):
    class Payload(BaseModel):
        message: str = Field(min_length=1, max_length=20000)

    def identity(request):
        if not request.headers.get("x-owner"):
            raise HTTPException(401, "login required")
        return SimpleNamespace(account_id=request.headers["x-owner"])

    app = FastAPI()
    install_ai_set(app, {"APP_PATHS": SimpleNamespace(data_root=tmp_path, web_root=tmp_path),
                         "request_identity": identity, "CanvasLLMRequest": request_type or Payload, "canvas_llm": llm})
    return app


def test_assistant_sse_preserves_deltas_result_and_auth(tmp_path):
    async def llm(payload, progress_callback):
        assert payload.message == "test"
        await progress_callback('{"progress":"正在读取')
        await progress_callback('选中角色。","tool":"read","arguments":{}}')
        return {"text": '{"tool":"read","arguments":{}}'}

    client = TestClient(stream_app(tmp_path, llm))
    url = "/api/ai-set/assistant/stream"
    assert client.post(url, json={"message": "test"}).status_code == 401
    assert client.post(url, headers={"x-owner": "a"}, json={}).status_code == 422
    response = client.post(url, headers={"x-owner": "a"}, json={"message": "test"})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert [event["type"] for event in events] == ["delta", "delta", "done"]
    assert events[-1]["result"]["text"].startswith('{"tool":"read"')


def test_assistant_sse_carries_upstream_errors(tmp_path):
    async def llm(payload, progress_callback):
        await progress_callback('{"progress":"正在连接')
        raise HTTPException(429, "平台限流，请稍后重试")

    response = TestClient(stream_app(tmp_path, llm)).post(
        "/api/ai-set/assistant/stream", headers={"x-owner": "a"}, json={"message": "test"})
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert events[-1] == {"type": "error", "detail": "平台限流，请稍后重试", "status": 429}
    assert not any(event["type"] == "done" for event in events)


def test_film_set_context_accepts_large_tool_result_without_changing_general_limit(tmp_path):
    from main import CanvasLLMRequest

    async def llm(payload, progress_callback):
        assert len(payload.message) == 180000
        assert progress_callback.large_context is True
        return {"text": "large scene accepted"}

    client = TestClient(stream_app(tmp_path, llm, CanvasLLMRequest))
    response = client.post("/api/ai-set/assistant/stream", headers={"x-owner": "a"}, json={"message": "景" * 180000})
    assert response.status_code == 200
    assert '"type": "done"' in response.text
    assert client.post("/api/ai-set/assistant/stream", headers={"x-owner": "a"}, json={"message": "x" * 2000001}).status_code == 422
    capabilities = client.get("/api/ai-set/capabilities", headers={"x-owner": "a"}).json()
    assert capabilities["assistant_message_max_length"] == 2000000

    with pytest.raises(ValidationError):
        CanvasLLMRequest(message="x" * 20001)


def test_assistant_disconnect_cancels_upstream_before_completion(tmp_path):
    async def check():
        cancelled = asyncio.Event()

        async def llm(payload, progress_callback):
            try:
                await progress_callback('{"progress":"正在读取')
                await asyncio.Event().wait()
            finally:
                cancelled.set()

        app = stream_app(tmp_path, llm)
        routes = [child for route in app.routes for child in
                  (route.original_router.routes if hasattr(route, "original_router") else [route])]
        endpoint = next(route.endpoint for route in routes if getattr(route, "path", None) == "/api/ai-set/assistant/stream")

        async def receive():
            return {"type": "http.request", "body": b'{"message":"test"}', "more_body": False}

        request = Request({"type": "http", "method": "POST", "path": "/api/ai-set/assistant/stream",
                           "headers": [(b"x-owner", b"a")]}, receive)
        response = await endpoint(request)
        first = await asyncio.wait_for(anext(response.body_iterator), timeout=2)
        assert '"type": "delta"' in first
        assert not cancelled.is_set(), "首个delta必须在模型完成之前发出"
        await response.body_iterator.aclose()
        assert cancelled.is_set(), "断线时必须取消上游，不能继续后台请求"

    asyncio.run(check())


def test_live_without_share_reports_idle_and_skips_write(service, tmp_path):
    import sqlite3
    headers = {"x-owner": "a"}
    assert service.put("/api/ai-set/workspaces/solo", headers=headers, json={"project": project()}).status_code == 200
    response = service.post("/api/ai-set/workspaces/solo/live", headers=headers, json={"time": 2, "playing": True, "ack": {}})
    assert response.status_code == 200
    assert response.json() == {"commands": [], "shared": False}
    db = sqlite3.connect(tmp_path / "ai-set" / "projects.sqlite3")
    try:
        assert db.execute("SELECT live FROM workspaces WHERE owner='a' AND key='solo'").fetchone()[0] == "{}"
    finally:
        db.close()
def test_assistant_history_survives_independent_sessions_and_stale_saves(service):
    a, b = {"x-owner": "a"}, {"x-owner": "b"}
    url = "/api/ai-set/assistant/history/stage-a"
    first = {"id": "first", "savedAt": 10, "messages": [{"text": str(i)} for i in range(60)]}
    second = {"id": "second", "savedAt": 20, "messages": [], "draft": "稍后继续"}
    def save(task, selected_at):
        return service.put(url, headers=a, json={"version": 1, "tasks": [task],
                                                 "activeId": task["id"], "selectedAt": selected_at})
    assert save(first, 10).json() == {"saved": True}
    assert save(second, 20).json() == {"saved": True}
    assert save({**first, "savedAt": 9, "messages": []}, 9).status_code == 200
    response = service.get(url, headers=a)
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["activeId"] == "second"
    assert {item["id"]: item for item in response.json()["tasks"]} == {"first": first, "second": second}
    assert service.get(url, headers=b).json()["tasks"] == []
    assert service.get(url.replace("stage-a", "stage-b"), headers=a).json()["tasks"] == []
    assert service.get(url).status_code == 401
