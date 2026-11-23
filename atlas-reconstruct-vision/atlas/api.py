from __future__ import annotations

import json
import os
import shutil
import uuid
import threading

import numpy as np
from dataclasses import asdict
from pathlib import Path

from fastapi import Body, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .masking import create_person_cutout, segment_person_crop
from .renderer import render_box_asset, render_candidate_frame, render_cutout_asset, _pixel_metrics, _sha256
from .scene import load_scene
from .schemas import SceneGraph

ROOT = Path(__file__).resolve().parents[1]
SCENE_PATH = ROOT / "templates" / "collage-03" / "scene.json"
UPLOADS = ROOT / "outputs" / "uploads"
OUTPUTS = ROOT / "outputs"
PERSON_MODEL = Path(
    os.environ.get(
        "ATLAS_PERSON_MASK_MODEL",
        r"D:\Program Files\SHIYIN AI\data\system\models\depth\person-mask\human_segmentation_pphumanseg_2023mar.onnx",
    )
)
UPLOADS.mkdir(parents=True, exist_ok=True)

SYNC_LOCK = threading.RLock()

app = FastAPI(title="Atlas Precision Replace", version="0.1.0")
app.mount("/static", StaticFiles(directory=ROOT / "studio"), name="static")
app.mount("/artifacts", StaticFiles(directory=OUTPUTS), name="artifacts")


@app.get("/")
def index() -> FileResponse:
    return FileResponse(ROOT / "studio" / "index.html")


@app.get("/reference.jpg")
def legacy_reference() -> FileResponse:
    return template_base()


@app.get("/architecture")
def architecture() -> FileResponse:
    return FileResponse(ROOT / "atlas-architecture-package" / "开发论证.html")


@app.get("/api/template")
def template() -> dict:
    loaded = load_scene(SCENE_PATH)
    payload = loaded.scene.model_dump(mode="json")
    payload["base_url"] = "/api/template/base"
    for slot in payload["slots"]:
        slot["mask_url"] = f"/api/template/masks/{slot['slot_id']}" if slot.get("mask_path") else None
    return payload


@app.get("/api/template/base")
def template_base() -> FileResponse:
    loaded = load_scene(SCENE_PATH)
    return FileResponse(loaded.resolve(loaded.scene.base_image), media_type="image/png")


@app.get("/api/template/masks/{slot_id}")
def template_mask(slot_id: str) -> FileResponse:
    loaded = load_scene(SCENE_PATH)
    try:
        slot = loaded.scene.slot(slot_id)
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    if not slot.mask_path:
        raise HTTPException(status_code=404, detail="该槽位尚无 Mask")
    return FileResponse(loaded.resolve(slot.mask_path), media_type="image/png")


@app.post("/api/template/sync")
def sync_template(payload: dict = Body(...)) -> dict:
    with SYNC_LOCK:
        try:
            return _sync_template(payload)
        except (KeyError, TypeError, ValueError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error


def _sync_template(payload: dict) -> dict:
    """保存演示编辑器中的槽位几何，并保留不可变版本快照。"""
    current = load_scene(SCENE_PATH).scene.model_dump(mode="json")
    existing = {item["slot_id"]: item for item in current["slots"]}
    anchor_map = {"脚底锚点": "feet", "中心锚点": "center", "腰线锚点": "waist", "左上角锚点": "top_left"}
    normalized = []
    for item in payload.get("slots", []):
        short_id = str(item["id"]).zfill(2)
        slot_id = f"SLOT_{short_id}"
        prior = existing.get(slot_id, {})
        normalized.append(
            {
                "slot_id": slot_id,
                "element_id": item.get("key") or prior.get("element_id") or f"manual_cut_{short_id}",
                "name": item.get("name") or prior.get("name") or f"手动槽位 {short_id}",
                "kind": prior.get("kind", "scene"),
                "bbox": [int(item["x"]), int(item["y"]), int(item["w"]), int(item["h"])],
                "anchor": anchor_map.get(item.get("anchor"), item.get("anchor", prior.get("anchor", "center"))),
                "fit": item.get("fit", prior.get("fit", "cover")),
                "z_index": int(item.get("z", prior.get("z_index", 1))),
                "mask_path": f"masks/slot-{short_id}.png",
                "repair_mask_path": prior.get("repair_mask_path"),
                "feather_px": prior.get("feather_px", 0.5),
                "grow_px": prior.get("grow_px", 0),
            }
        )
    if not normalized:
        raise HTTPException(status_code=400, detail="至少需要一个槽位")
    for item in normalized:
        prior = existing.get(item["slot_id"])
        if prior and item["bbox"] == prior["bbox"]:
            item["mask_path"] = prior["mask_path"]
    if normalized == current["slots"]:
        return template()
    current["slots"] = normalized
    current["version"] = int(current.get("version", 0)) + 1
    try:
        scene = SceneGraph.model_validate(current)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    template_dir = SCENE_PATH.parent
    base_path = template_dir / scene.base_image
    for slot in scene.slots:
        prior = existing.get(slot.slot_id)
        if prior and list(slot.bbox) == prior["bbox"]:
            continue
        slot.mask_path = f"versions/v{scene.version:04d}/masks/{slot.slot_id}.png"
        mask_path = template_dir / slot.mask_path
        if slot.kind.value == "person" and slot.slot_id == "SLOT_01":
            if not PERSON_MODEL.is_file():
                raise HTTPException(status_code=500, detail=f"人物分割模型不存在：{PERSON_MODEL}")
            segment_person_crop(base_path, slot.bbox, PERSON_MODEL, mask_path)
        else:
            mask = Image.new("L", (scene.canvas.width, scene.canvas.height), 0)
            x, y, width, height = slot.bbox
            mask.paste(255, (x, y, x + width, y + height))
            mask_path.parent.mkdir(parents=True, exist_ok=True)
            mask.save(mask_path, format="PNG")
    serialized = json.dumps(scene.model_dump(mode="json"), ensure_ascii=False, indent=2)
    versions = template_dir / "versions"
    versions.mkdir(parents=True, exist_ok=True)
    snapshot = scene.model_dump(mode="json")
    snapshot["base_image"] = "../" + scene.base_image
    for item in snapshot["slots"]:
        item["mask_path"] = "../" + item["mask_path"]
        if item.get("repair_mask_path"):
            item["repair_mask_path"] = "../" + item["repair_mask_path"]
    (versions / f"scene-v{scene.version:04d}.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary = SCENE_PATH.with_suffix(".json.tmp")
    temporary.write_text(serialized, encoding="utf-8")
    temporary.replace(SCENE_PATH)
    return template()


@app.post("/api/render")
def render(
    candidate: UploadFile = File(...),
    slot_id: str = Form("SLOT_01"),
    feather_px: float = Form(1.5, ge=0, le=32),
    grow_px: int = Form(1, ge=-32, le=32),
    inpaint_radius: float = Form(5.0, gt=0, le=32),
) -> dict:
    suffix = Path(candidate.filename or "candidate.png").suffix.lower()
    if suffix not in {".png", ".jpg", ".jpeg", ".webp"}:
        raise HTTPException(status_code=400, detail="候选帧只支持 PNG/JPG/WebP")
    job_id = uuid.uuid4().hex[:12]
    upload_path = UPLOADS / f"{job_id}{suffix}"
    with upload_path.open("wb") as handle:
        shutil.copyfileobj(candidate.file, handle)
    output_path = OUTPUTS / f"atlas-{job_id}.png"
    try:
        loaded = load_scene(SCENE_PATH)
        slot = loaded.scene.slot(slot_id)
        expected = (loaded.scene.canvas.width, loaded.scene.canvas.height)
        candidate_size = Image.open(upload_path).size
        if candidate_size == expected:
            mode = "candidate_frame"
            output, manifest, metrics = render_candidate_frame(
                SCENE_PATH,
                slot_id,
                upload_path,
                output_path,
                feather_px=feather_px,
                grow_px=grow_px,
            )
        elif slot.kind.value == "person":
            if not PERSON_MODEL.is_file():
                raise FileNotFoundError(f"人物分割模型不存在：{PERSON_MODEL}")
            mode = "cutout_asset"
            cutout_path = UPLOADS / f"{job_id}.cutout.png"
            create_person_cutout(upload_path, PERSON_MODEL, cutout_path, leg_gap_cleanup=True)
            output, manifest, metrics = render_cutout_asset(
                SCENE_PATH,
                slot_id,
                cutout_path,
                output_path,
                inpaint_radius=inpaint_radius,
            )
        else:
            mode = "box_asset"
            output, manifest, metrics = render_box_asset(SCENE_PATH, slot_id, upload_path, output_path)
    except (ValueError, KeyError, OSError) as error:
        upload_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(error)) from error
    manifest_data = json.loads(manifest.read_text(encoding="utf-8"))
    return {
        "job_id": job_id,
        "mode": mode,
        "output_url": f"/artifacts/{output.name}",
        "manifest_url": f"/artifacts/{manifest.name}",
        "qa": asdict(metrics),
        "manifest": manifest_data,
    }


@app.post("/api/render-batch")
def render_batch(
    candidates: list[UploadFile] = File(...),
    slot_ids: list[str] = Form(...),
) -> dict:
    if len(candidates) != len(slot_ids) or not candidates:
        raise HTTPException(status_code=400, detail="候选素材与槽位数量必须一致且不能为空")
    if len(set(slot_ids)) != len(slot_ids):
        raise HTTPException(status_code=400, detail="同一批次不能重复绑定同一槽位")
    job_id = uuid.uuid4().hex[:12]
    current_scene_path = SCENE_PATH
    steps: list[dict] = []
    final_output: Path | None = None
    final_metrics = None
    original = load_scene(SCENE_PATH)
    try:
        bindings = sorted(zip(candidates, slot_ids, strict=True), key=lambda pair: (original.scene.slot(pair[1]).z_index, pair[1]))
    except KeyError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    frozen = original.scene.model_dump(mode="json")
    frozen["base_image"] = str(original.resolve(original.scene.base_image))
    for item in frozen["slots"]:
        if item.get("mask_path"):
            item["mask_path"] = str(original.resolve(item["mask_path"]))
        if item.get("repair_mask_path"):
            item["repair_mask_path"] = str(original.resolve(item["repair_mask_path"]))
    current_scene_path = UPLOADS / f"{job_id}-scene-start.json"
    current_scene_path.write_text(json.dumps(frozen, ensure_ascii=False, indent=2), encoding="utf-8")
    support = np.zeros((original.scene.canvas.height, original.scene.canvas.width), dtype=np.uint8)
    for index, (candidate, slot_id) in enumerate(bindings):
        suffix = Path(candidate.filename or "candidate.png").suffix.lower()
        if suffix not in {".png", ".jpg", ".jpeg", ".webp"}:
            raise HTTPException(status_code=400, detail=f"{slot_id} 的素材格式不受支持")
        upload_path = UPLOADS / f"{job_id}-{index:02d}{suffix}"
        with upload_path.open("wb") as handle:
            shutil.copyfileobj(candidate.file, handle)
        loaded = load_scene(current_scene_path)
        try:
            slot = loaded.scene.slot(slot_id)
            expected = (loaded.scene.canvas.width, loaded.scene.canvas.height)
            candidate_size = Image.open(upload_path).size
            stage_output = OUTPUTS / (f"atlas-{job_id}.png" if index == len(candidates) - 1 else f"atlas-{job_id}-stage-{index:02d}.png")
            if candidate_size == expected:
                mode = "candidate_frame"
                output, step_manifest, metrics = render_candidate_frame(current_scene_path, slot_id, upload_path, stage_output)
            elif slot.kind.value == "person":
                mode = "cutout_asset"
                cutout_path = UPLOADS / f"{job_id}-{index:02d}.cutout.png"
                create_person_cutout(upload_path, PERSON_MODEL, cutout_path, leg_gap_cleanup=True)
                output, step_manifest, metrics = render_cutout_asset(current_scene_path, slot_id, cutout_path, stage_output)
            else:
                mode = "box_asset"
                output, step_manifest, metrics = render_box_asset(current_scene_path, slot_id, upload_path, stage_output)
        except (ValueError, KeyError, OSError) as error:
            raise HTTPException(status_code=400, detail=f"{slot_id}: {error}") from error
        step_data = json.loads(step_manifest.read_text(encoding="utf-8"))
        support = np.maximum(support, np.asarray(Image.open(step_data["support_mask"]).convert("L")))
        steps.append({"slot_id": slot_id, "mode": mode, "asset_sha256": _sha256(upload_path), "manifest": step_data, "qa": asdict(metrics)})
        final_output, final_metrics = output, metrics
        if index < len(candidates) - 1:
            temporary_payload = loaded.scene.model_dump(mode="json")
            temporary_payload["base_image"] = str(output)
            for item in temporary_payload["slots"]:
                if item.get("mask_path"):
                    item["mask_path"] = str(loaded.resolve(item["mask_path"]))
                if item.get("repair_mask_path"):
                    item["repair_mask_path"] = str(loaded.resolve(item["repair_mask_path"]))
            current_scene_path = UPLOADS / f"{job_id}-scene-{index:02d}.json"
            current_scene_path.write_text(json.dumps(temporary_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    assert final_output is not None and final_metrics is not None
    manifest_path = OUTPUTS / f"atlas-{job_id}.manifest.json"
    changed, inside, outside, active, ratio = _pixel_metrics(Image.open(original.resolve(original.scene.base_image)), Image.open(final_output), Image.fromarray(support))
    qa = {"output_sha256": _sha256(final_output), "changed_pixels": changed, "changed_inside_mask": inside, "changed_outside_mask": outside, "active_mask_pixels": active, "inside_change_ratio": round(ratio, 6), "all_steps_outside_mask_zero": all(step["qa"]["changed_outside_mask"] == 0 for step in steps)}
    Image.fromarray(support).save(final_output.with_suffix(".mask.png"))
    aggregate = {
        "engine": "atlas-precision-replace/0.1.0",
        "job_id": job_id,
        "mode": "batch",
        "template_id": original.scene.template_id,
        "template_version": original.scene.version,
        "steps": steps,
        "output": str(final_output),
        "qa": qa,
    }
    manifest_path.write_text(json.dumps(aggregate, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "job_id": job_id,
        "mode": "batch",
        "output_url": f"/artifacts/{final_output.name}",
        "manifest_url": f"/artifacts/{manifest_path.name}",
        "qa": qa,
        "steps": steps,
    }


from .edit_jobs import router as ai_router
app.include_router(ai_router, prefix="/api/ai")
from .local_edits import router as local_router
from .layer_edits import router as layers_router
app.include_router(ai_router, prefix="/api/atlas")
app.include_router(local_router, prefix="/api/atlas")
app.include_router(layers_router, prefix="/api/atlas")
from .task_history import router as history_router
app.include_router(history_router, prefix="/api/atlas")
