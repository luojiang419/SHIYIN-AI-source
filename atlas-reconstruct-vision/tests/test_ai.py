import io
import json

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from atlas.api import app
from atlas import edit_jobs as jobs
from atlas.edit_contracts import EditDocument, EditSlot
from atlas.submission import groups, pad_for_model, restore_canvas


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs, "DATA", tmp_path / "ai")
    monkeypatch.setattr(jobs, "url", lambda p: "/artifacts/test/" + p.name)
    monkeypatch.setattr(
        jobs.ai_provider,
        "capabilities",
        lambda: {"configured": True, "generator_available": True, "generation_model": "test-model"},
    )
    return TestClient(app)


def png(color="red", size=(40, 70)):
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def run_prepared_worker(identifier, selected):
    # 工作线程现在只执行已获准启动的任务，测试也遵循 prepared→running 生命周期。
    out = jobs.folder("jobs", identifier)
    state = jobs.read(out / "job.json")
    state.update(status="running", run_token="test-run")
    jobs.write_json(out / "job.json", state)
    jobs.run_worker(identifier, selected)


def prepare(client, mode="precise", bindings=None):
    doc = client.post("/api/ai/documents/default").json()
    ref = client.post(
        "/api/ai/references", files={"image": ("ref.png", png(), "image/png")}
    ).json()
    response = client.post(
        "/api/ai/jobs/prepare",
        json={
            "document_id": doc["document_id"],
            "version": doc["version"],
            "mode": mode,
            "bindings": bindings or {"SLOT_03": ref["reference_id"]},
        },
    )
    assert response.status_code == 200, response.text
    return doc, response.json()


def test_roundtrip_padding_has_no_geometry_drift():
    source = Image.new("RGB", (157, 281), "red")
    padded, aspect, transform = pad_for_model(source)
    assert restore_canvas(padded, transform).tobytes() == source.tobytes()
    with pytest.raises(ValueError):
        restore_canvas(Image.new("RGB", (400, 100)), transform)


def test_overlap_groups_transitive():
    slots = [
        EditSlot(slot_id=f"SLOT_{i + 1:02d}", name="test", bbox=b)
        for i, b in enumerate(
            [(0, 0, 20, 20), (30, 0, 20, 20), (15, 0, 20, 20), (100, 100, 10, 10)]
        )
    ]
    assert sorted(map(len, groups(slots, "precise"))) == [1, 3]
    assert len(groups(slots, "quick")) == 1


def test_package_freezes_mapping_masks_and_reference_order(client):
    doc, job = prepare(client)
    out = jobs.folder("jobs", job["job_id"])
    package = json.loads((out / "submission.json").read_text(encoding="utf-8"))
    assert package["resolution"] == "2K"
    assert package["groups"][0]["images"][-1].endswith("SLOT_03-reference.png")
    assert len(package["groups"][0]["images"]) == 3
    frozen = (out / "original.png").read_bytes()
    doc["slots"][2]["bbox"] = [10, 10, 100, 100]
    assert (
        client.put("/api/ai/documents/" + doc["document_id"], json=doc).status_code
        == 200
    )
    assert (out / "original.png").read_bytes() == frozen
    assert package["document"]["slots"][2]["bbox"] == [519, 160, 236, 403]
    mask = np.asarray(Image.open(out / "allowed.png"))
    assert mask[460, 560] == 0
    assert mask[350, 650] == 255


def test_artwork_library_favorite_and_trash_state(client):
    _, job = prepare(client)
    identifier = job["job_id"]

    favorite = client.patch(
        f"/api/ai/jobs/{identifier}/library", json={"favorite": True}
    )
    assert favorite.status_code == 200
    assert favorite.json()["favorite"] is True

    trashed = client.patch(
        f"/api/ai/jobs/{identifier}/library", json={"trashed": True}
    )
    assert trashed.status_code == 200
    assert trashed.json()["trashed_at"] is not None
    assert client.get("/api/ai/jobs").json() == []
    assert client.get("/api/ai/jobs?include_trashed=true").json()[0]["job_id"] == identifier

    restored = client.patch(
        f"/api/ai/jobs/{identifier}/library", json={"trashed": False}
    )
    assert restored.status_code == 200
    assert restored.json()["trashed_at"] is None


def test_review_group_survives_document_copy_and_excludes_other_images(client):
    doc, first = prepare(client)
    _, second = prepare(client)
    source = doc["source_image_id"]
    assert first["source_image_id"] == second["source_image_id"] == source
    copied = client.post(f"/api/ai/jobs/{first['job_id']}/copy-document").json()
    assert copied["source_image_id"] == source
    assert client.get(f"/api/ai/documents/{copied['document_id']}").json()["source_image_id"] == source
    other = client.post('/api/ai/documents', files={'image': ('other.png', png(), 'image/png')}).json()
    assert other['source_image_id'] != source
    assert client.get('/api/ai/jobs', params={'source_image_id': other['source_image_id']}).json() == []
    found = client.get('/api/ai/jobs', params={'source_image_id': source}).json()
    assert {item['job_id'] for item in found} == {first['job_id'], second['job_id']}
    client.patch(f"/api/ai/jobs/{first['job_id']}/library", json={'trashed': True})
    found = client.get('/api/ai/jobs', params={'source_image_id': source}).json()
    assert [item['job_id'] for item in found] == [second['job_id']]


def test_worker_precise_preserves_outside_and_quick_reports_changes(
    client, monkeypatch
):
    def generate(prompt, images, aspect, output, settings=None):
        output.mkdir(parents=True)
        image = Image.open(images[0]).convert("RGB")
        image.paste("red", (0, 0, image.width, image.height))
        image.save(output / "test.png")
        return output / "test.png"

    monkeypatch.setattr(jobs.ai_provider, "generate", generate)
    monkeypatch.setattr(jobs, "group_alignment", lambda *args: {"passed": True})
    for mode in ["precise", "quick"]:
        _, job = prepare(client, mode)
        run_prepared_worker(job["job_id"], ["group-01"])
        result = client.get("/api/ai/jobs/" + job["job_id"]).json()
        assert result["status"] == "succeeded"
        assert result["qa"]["changed_outside_allowed_region"] == 0
        assert result["qa"]["protected_composite"]
        assert result["qa"]["raw_candidate_changed_outside"] > 0
        assert result["qa"]["visual_review"] == "pending"


def test_bad_inputs_and_document_version_conflict(client):
    doc, job = prepare(client)
    assert (
        client.put("/api/ai/documents/" + doc["document_id"], json=doc).status_code
        == 200
    )
    assert (
        client.put("/api/ai/documents/" + doc["document_id"], json=doc).status_code
        == 409
    )
    doc["slots"][0]["bbox"] = [1000, 0, 100, 100]
    assert (
        client.put("/api/ai/documents/" + doc["document_id"], json=doc).status_code
        == 422
    )
    assert (
        client.post(
            "/api/ai/references", files={"image": ("bad.png", b"bad", "image/png")}
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/ai/jobs/prepare",
            json={
                "document_id": doc["document_id"],
                "version": 2,
                "mode": "other",
                "bindings": {"SLOT_01": "a" * 12},
            },
        ).status_code
        == 422
    )


def test_run_idempotency_and_restart_uncertainty(client, monkeypatch):
    _, job = prepare(client)
    calls = []
    monkeypatch.setattr(jobs.POOL, "submit", lambda *args: calls.append(args))
    first = client.post("/api/ai/jobs/" + job["job_id"] + "/run")
    second = client.post("/api/ai/jobs/" + job["job_id"] + "/run")
    assert first.status_code == second.status_code == 200
    assert len(calls) == 1
    with jobs.LOCK:
        jobs.ACTIVE.discard("job:" + job["job_id"])
    assert client.get("/api/ai/jobs/" + job["job_id"]).json()["status"] == "unknown"


def test_unknown_request_requires_explicit_retry_acknowledgement(client, monkeypatch):
    _, job = prepare(client)

    def fail(*args):
        raise jobs.ai_provider.ProviderError("timeout", True)

    monkeypatch.setattr(jobs.ai_provider, "generate", fail)
    run_prepared_worker(job["job_id"], ["group-01"])
    assert client.get("/api/ai/jobs/" + job["job_id"]).json()["status"] == "unknown"
    assert (
        client.post(
            "/api/ai/jobs/" + job["job_id"] + "/retry", json={"group_ids": ["group-01"]}
        ).status_code
        == 409
    )


def test_analysis_does_not_overwrite_until_reviewed(client, monkeypatch):
    doc = client.post("/api/ai/documents/default").json()
    monkeypatch.setattr(
        jobs.ai_provider,
        "analyze",
        lambda *args: {
            "slots": [
                {
                    "name": "新识别",
                    "box_2d": [100, 100, 500, 500],
                    "style": "白描边",
                    "confidence": 0.7,
                }
            ]
        },
    )
    identifier = "a" * 12
    out = jobs.folder("analyses", identifier)
    out.mkdir(parents=True)
    jobs.analyze_worker(identifier, EditDocument.model_validate(doc))
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "succeeded"
    assert (
        len(client.get("/api/ai/documents/" + doc["document_id"]).json()["slots"]) == 9
    )
    assert result["document"]["reviewed"] is False


def test_original_and_reference_dimensions_preserved(client):
    source = png(size=(2100, 100))
    doc = client.post(
        "/api/ai/documents", files={"image": ("original.png", source, "image/png")}
    ).json()
    ref = client.post(
        "/api/ai/references", files={"image": ("ref.png", source, "image/png")}
    ).json()
    assert doc["width"] == 2100
    assert ref["width"] == 2100


def test_alignment_rejects_layout_shift_but_accepts_identical():
    rng = np.random.default_rng(22)
    original = Image.fromarray(rng.integers(0, 255, (300, 300, 3), dtype=np.uint8))
    mask = Image.new("L", original.size, 0)
    assert jobs.group_alignment(original, original, mask)["passed"]
    shifted = Image.new("RGB", original.size)
    shifted.paste(original, (18, 0))
    assert not jobs.group_alignment(original, shifted, mask)["passed"]


def test_annotation_marker_is_rejected():
    from PIL import ImageDraw

    original = Image.new("RGB", (200, 200), "white")
    candidate = original.copy()
    ImageDraw.Draw(candidate).rectangle((20, 20, 150, 170), outline="#f24868", width=2)
    assert jobs.marker_residue(
        original,
        candidate,
        {"slot_ids": ["SLOT_01"], "context": [0, 0, 200, 200]},
        {"slots": [{"slot_id": "SLOT_01", "bbox": [20, 20, 131, 151]}]},
    )


def test_reference_bindings_persist_and_deleted_slot_cannot_keep_binding(client):
    doc = client.post("/api/ai/documents/default").json()
    ref = client.post(
        "/api/ai/references", files={"image": ("ref.png", png(), "image/png")}
    ).json()
    doc["reference_bindings"] = {"SLOT_03": ref["reference_id"]}
    saved = client.put("/api/ai/documents/" + doc["document_id"], json=doc)
    assert saved.status_code == 200
    assert saved.json()["reference_bindings"] == doc["reference_bindings"]
    assert client.get("/api/ai/references/" + ref["reference_id"]).status_code == 200
    invalid = saved.json()
    invalid["slots"] = [s for s in invalid["slots"] if s["slot_id"] != "SLOT_03"]
    assert (
        client.put("/api/ai/documents/" + doc["document_id"], json=invalid).status_code
        == 422
    )


def test_visual_review_reports_issues_without_rewriting_result(client, monkeypatch):
    _, job = prepare(client)
    out = jobs.folder("jobs", job["job_id"])
    Image.open(out / "original.png").save(out / "final.png")
    state = jobs.read(out / "job.json")
    state["status"] = "succeeded"
    state["groups"][0]["status"] = "succeeded"
    jobs.write_json(out / "job.json", state)
    before = (out / "final.png").read_bytes()
    monkeypatch.setattr(
        jobs.ai_provider,
        "analyze",
        lambda *args: {"passed": False, "issues": ["残留编号"], "summary": "需修正"},
    )
    jobs.review_worker(job["job_id"])
    result = client.get("/api/ai/jobs/" + job["job_id"]).json()
    assert result["visual_review"] == "issues"
    assert (out / "final.png").read_bytes() == before


@pytest.mark.parametrize("mode", ["precise", "quick"])
def test_real_ai_candidate_composite_regression(mode, tmp_path):
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "fixtures/ai-regression" / mode
    evidence = json.loads((root / "evidence.json").read_text(encoding="utf-8"))
    original = Image.open(root / "original.png").convert("RGB")
    candidate = Image.open(root / "candidate.png").convert("RGB")
    mask = Image.open(root / "allowed.png").convert("L")
    x, y, w, h = evidence["context"]
    layer = original.copy()
    layer.paste(candidate, (x, y))
    hard_cut = Image.composite(layer, original, mask)
    # 真实生成样本保留旧结果作对照：新合成只改善边界，深处内容保持不变。
    assert hard_cut.tobytes() == Image.open(root / "final.png").convert("RGB").tobytes()
    (tmp_path / "group-01").mkdir()
    for source, target in [
        (root / "original.png", tmp_path / "original.png"),
        (root / "candidate.png", tmp_path / "group-01/candidate.png"),
        (root / "allowed.png", tmp_path / "group-01/allowed.png"),
    ]:
        target.write_bytes(source.read_bytes())
    state = {"mode": mode, "groups": [{"group_id": "group-01", "status": "succeeded", "context": evidence["context"], "alignment": {"passed": True}}]}
    jobs.composite_job(tmp_path, state)
    actual = np.asarray(Image.open(tmp_path / "final.png").convert("RGB"))
    old = np.asarray(original)
    before = np.asarray(hard_cut)
    allowed = np.asarray(mask) > 0
    distance = cv2.distanceTransform(allowed.astype(np.uint8), cv2.DIST_L2, 3)
    edge = allowed & (distance < 1.1)
    interior = allowed & (distance >= 24)
    assert np.array_equal(actual[~allowed], old[~allowed])
    assert np.array_equal(actual[interior], before[interior])
    before_jump = np.abs(before[edge].astype(np.int16) - old[edge].astype(np.int16)).mean()
    after_jump = np.abs(actual[edge].astype(np.int16) - old[edge].astype(np.int16)).mean()
    assert after_jump < before_jump * 0.1
    assert state["qa"]["compositor_revision"] == "3"
    assert state["qa"]["changed_outside_allowed_region"] == 0


def test_unaligned_quick_candidate_keeps_mask_protection(client, monkeypatch):
    _, job = prepare(client, "quick")
    out = jobs.folder("jobs", job["job_id"])
    state = jobs.read(out / "job.json")
    g = state["groups"][0]
    Image.new("RGB", (770, 884), "red").save(out / "group-01/candidate.png")
    g["status"] = "succeeded"
    g["alignment"] = {"passed": False}
    jobs.composite_job(out, state)
    assert state["qa"]["changed_outside_allowed_region"] == 0
    assert state["qa"]["protected_composite"]


def test_copy_job_restores_frozen_settings_without_overwriting_original(client):
    document, job = prepare(client)
    copied = client.post("/api/ai/jobs/" + job["job_id"] + "/copy-document")
    assert copied.status_code == 200
    result = copied.json()
    assert result["document_id"] != document["document_id"]
    assert result["slots"] == document["slots"]
    assert "SLOT_03" in result["reference_bindings"]
    assert (
        client.get("/api/ai/documents/" + document["document_id"]).json()["version"]
        == document["version"]
    )


def test_submission_download_is_attachment_and_valid_zip(client):
    import zipfile

    _, job = prepare(client)
    response = client.get(job["submission_url"])
    assert response.status_code == 200
    assert "attachment;" in response.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(response.content)) as package:
        assert package.testzip() is None
        assert {"original.png", "annotated.png", "submission.json"} <= set(
            package.namelist()
        )


def test_host_account_job_listing_and_download_prefix(client, tmp_path, monkeypatch):
    account_root = tmp_path / "account-runtime"
    monkeypatch.setattr(jobs, "_runtime", {"data_root": lambda: account_root, "prefix": "/api/atlas"})
    _, job = prepare(client)
    response = client.get("/api/ai/jobs")
    assert response.status_code == 200
    assert [item["job_id"] for item in response.json()] == [job["job_id"]]
    assert job["result_download_url"].startswith("/api/atlas/jobs/")
    assert (account_root / "jobs" / job["job_id"] / "job.json").exists()
    monkeypatch.setitem(jobs._runtime, "data_root", lambda: tmp_path / "other-account")
    assert client.get("/api/ai/jobs").json() == []


def test_generation_worker_inherits_account_context(client, monkeypatch):
    from contextvars import ContextVar
    from concurrent.futures import ThreadPoolExecutor
    account = ContextVar("atlas_test_account", default="missing")
    _, job = prepare(client)
    observed = []
    with ThreadPoolExecutor(max_workers=1) as pool:
        monkeypatch.setattr(jobs, "POOL", pool)
        monkeypatch.setattr(jobs, "run_worker", lambda *_: observed.append(account.get()))
        token = account.set("current-account")
        try:
            jobs.start_job(job["job_id"])
        finally:
            account.reset(token)
    jobs.ACTIVE.discard("job:" + job["job_id"])
    assert observed == ["current-account"]
