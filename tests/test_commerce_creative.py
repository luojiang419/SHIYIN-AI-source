"""验证创意项目的付费提交边界、账号隔离与断线恢复，而非界面模板。"""
import asyncio
import copy
import contextvars
import io
import json
from pathlib import Path
import time
from types import SimpleNamespace
import zipfile

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel, ConfigDict
from PIL import Image
import pytest

from canvas_core.commerce_creative import build_slots, clean_brief, parse_plan, register_commerce_creative


class Payload(BaseModel):
    model_config = ConfigDict(extra="allow")


@pytest.fixture
def service(tmp_path):
    owner = contextvars.ContextVar("creative_test_owner", default="admin")
    documents = {}
    calls = []
    tasks = {}
    picture = tmp_path / "product.png"
    Image.new("RGB", (160, 80), "#e9dcc7").save(picture)

    class DB:
        def load_tasks(self, kind):
            return [copy.deepcopy(value) for (account, _, _), value in documents.items()
                    if account == owner.get() and value["type"] == kind]

        def upsert_task(self, kind, value):
            documents[(owner.get(), kind, value["id"])] = copy.deepcopy(value)

        def delete_task(self, kind, identity):
            documents.pop((owner.get(), kind, identity), None)

    def prepare(payload):
        if payload.provider_id != "configured":
            from fastapi import HTTPException
            raise HTTPException(400, "平台不可用")
        if len(payload.inputs) > 4:
            from fastapi import HTTPException
            raise HTTPException(400, "参考图过多")

    async def create(payload):
        calls.append(payload.model_dump())
        identity = f"task_{len(calls)}"
        task = dict(id=identity, status="succeeded", result={"images": ["/output/product.png"]}, prompt=payload.options["instruction"], route={"provider_id": "configured", "model": "real-config-model"})
        tasks[identity] = task
        return task

    async def capabilities():
        return {"models": [{"provider_id": "configured", "model": "real-config-model"}]}

    ctx = dict(DATABASE=DB(), current_account_id=owner.get,
               output_file_from_url=lambda url: str(picture) if url == "/output/product.png" else None,
               internal_media_request_path=lambda url: url, normalize_local_media_origins=lambda data: data,
               ensure_ecommerce_tasks_loaded=lambda: None, ECOMMERCE_TASKS=tasks,
               current_account_task=lambda values, identity: values.get(identity, {}),
               EcommerceTaskRequest=Payload, prepare_ecommerce_request=prepare,
               create_ecommerce_task=create, public_ecommerce_route=lambda route: route,
               configured_ecommerce_vision_route=lambda: None, get_ecommerce_capabilities=capabilities)
    app = FastAPI()

    @app.middleware("http")
    async def account(request, call_next):
        token = owner.set(request.headers.get("x-test-owner", "admin"))
        try:
            return await call_next(request)
        finally:
            owner.reset(token)

    register_commerce_creative(app, ctx)
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, ctx=ctx, calls=calls, documents=documents)


def draft(**overrides):
    data = {"brief": {"name": "手冲咖啡壶", "description": "不锈钢细口，适合手冲", "mode": "ultra", "scope": "ultra_main"},
            "materials": [{"id": "m1", "url": "/output/product.png", "name": "咖啡壶", "category": "product"}],
            "route": {"provider_id": "configured", "model": "real-config-model"}}
    data.update(overrides)
    return data


BASE = "/api/ecommerce/creative/projects"


def wait_done(client, identity):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        data = client.get(f"{BASE}/{identity}").json()
        if data["status"] not in {"running", "planning", "stopping"}:
            return data
        time.sleep(.05)
    raise AssertionError("任务未完成")


def test_custom_layout_and_planner_preserve_user_contract():
    brief = clean_brief(dict(mode="master", scope="custom", main=1, sub=2, aplus=3))
    slots = build_slots(brief)
    assert len(slots) == 6
    assert [item["aspect_ratio"] for item in slots] == ["1:1"] * 3 + ["21:9"] * 3
    proposal = {"strategy": "统一深色摄影", "slots": [{"id": slot["id"], "prompt": "清晰具体的摄影构图与商品卖点指令。" * 4, "aspect_ratio": "9:16"} for slot in reversed(slots)]}
    _, result = parse_plan(json.dumps(proposal), slots)
    assert [item["id"] for item in result] == [item["id"] for item in slots]
    assert result[0]["aspect_ratio"] == "1:1"
    proposal["slots"].pop()
    with pytest.raises(ValueError, match="图位数量"):
        parse_plan(json.dumps(proposal), slots)


def test_real_task_adapter_idempotency_and_export(service):
    client = service.client
    project = client.post(BASE, json=draft()).json()
    identity = project["id"]
    request = {"request_id": "one-paid-request", "slot_ids": ["slot_1"]}
    assert client.post(f"{BASE}/{identity}/generate", json=request).status_code == 200
    assert client.post(f"{BASE}/{identity}/generate", json=request).status_code == 200
    completed = wait_done(client, identity)
    assert len(service.calls) == 1
    payload = service.calls[0]
    assert payload["operation"] == "universal" and payload["options"]["prompt_policy"] == "free"
    assert payload["count"] == 1 and payload["provider_id"] == "configured"
    assert len(completed["slots"][0]["versions"]) == 1
    assert all(not slot["versions"] for slot in completed["slots"][1:])
    response = client.get(f"{BASE}/{identity}/export")
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert "project.json" in archive.namelist()
        assert len([name for name in archive.namelist() if name.endswith(".png")]) == 1


def test_account_isolation_revision_and_preflight_do_not_charge(service):
    client = service.client
    project = client.post(BASE, json=draft()).json()
    path = f"{BASE}/{project['id']}"
    assert client.get(path, headers={"x-test-owner": "other"}).status_code == 404
    assert client.get(BASE, headers={"x-test-owner": "other"}).json()["projects"] == []
    assert client.put(path, json={**draft(), "revision": -1}).status_code == 409
    assert client.put(path, json={**draft(), "revision": project["revision"], "route": {"provider_id": "missing"}}).status_code == 200
    assert client.post(path + "/generate", json={"request_id": "preflight-no-charge", "slot_ids": ["slot_1"]}).status_code == 400
    assert not service.calls


def test_restart_never_resubmits_and_keeps_existing_versions(service):
    client = service.client
    project = client.post(BASE, json=draft()).json()
    stored = next(iter(service.documents.values()))
    stored["status"] = "running"
    stored["slots"][0].update(status="queued", task_id="")
    restored = client.get(f"{BASE}/{project['id']}").json()
    assert restored["slots"][0]["status"] == "interrupted"
    assert not service.calls


def test_mobile_reflow_uses_selected_version_and_normalizes_download(service):
    client = service.client
    project = client.post(BASE, json=draft()).json()
    path = f"{BASE}/{project['id']}"
    response = client.post(path + "/generate", json={"request_id": "mobile-request-1", "action": "mobile", "source_url": "/output/product.png"})
    assert response.status_code == 200
    completed = wait_done(client, project["id"])
    assert service.calls[0]["aspect_ratio"] == "4:3"
    assert len(service.calls[0]["inputs"]) == 1  # 底图已含完整内容，不混入其它商品参考。
    assert completed["slots"][-1]["kind"] == "mobile"
    with zipfile.ZipFile(io.BytesIO(client.get(path + "/export").content)) as archive:
        name = next(name for name in archive.namelist() if "1200x900" in name)
        assert Image.open(io.BytesIO(archive.read(name))).size == (1200, 900)


def test_material_batch_mobile_and_crop_archive(service):
    client = service.client
    project = client.post(BASE, json=draft()).json()
    path = f"{BASE}/{project['id']}"
    response = client.post(path + "/generate", json={"request_id": "mobile-material-batch", "action": "mobile", "material_ids": ["m1"]})
    assert response.status_code == 200
    wait_done(client, project["id"])
    assert len(service.calls) == 1 and len(service.calls[0]["inputs"]) == 1
    response = client.post(path + "/crops", json={"source_url": "/output/product.png", "regions": [[0, 0, 40, 40], [40, 0, 100, 70]]})
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert len(archive.namelist()) == 2
        assert Image.open(io.BytesIO(archive.read("crop_01.jpg"))).size == (40, 40)
    assert client.post(path + "/crops", json={"source_url": "/output/product.png", "regions": [[-1, 0, 40, 40]]}).status_code == 400


def test_brief_changes_require_new_plan_before_any_paid_request(service):
    client = service.client
    project = client.post(BASE, json=draft()).json()
    changed = draft()
    changed["brief"]["description"] = "另一款商品，不应沿用旧提示词"
    path = f"{BASE}/{project['id']}"
    assert client.put(path, json={**changed, "revision": project["revision"]}).status_code == 200
    assert client.post(path + "/generate", json={"request_id": "changed-brief-1", "slot_ids": ["slot_1"]}).status_code == 400
    assert not service.calls


@pytest.mark.parametrize("template_only", [False, True])
@pytest.mark.parametrize("missing", ["name", "description", "materials", "product"])
def test_planning_requires_product_info_and_materials(service, template_only, missing):
    body = draft()
    if missing in {"name", "description"}:
        body["brief"][missing] = "   "
    elif missing == "materials":
        body["materials"] = []
    else:
        body["materials"][0]["category"] = "style"
    project = service.client.post(BASE, json=body).json()
    response = service.client.post(f"{BASE}/{project['id']}/plan", json={"template_only": template_only})
    assert response.status_code == 400
    assert "请填写" in response.json()["detail"] or "产品主体图" in response.json()["detail"]
    assert service.client.get(f"{BASE}/{project['id']}").json()["status"] == "draft"
    assert not service.calls
