from pathlib import Path

import numpy as np
from PIL import Image

from atlas.renderer import render_candidate_frame, render_cutout_asset
from atlas.scene import load_scene

ROOT = Path(__file__).resolve().parents[1]
SCENE = ROOT / "templates/collage-03/scene.json"


def test_render_is_deterministic_and_never_changes_outside_mask(tmp_path: Path) -> None:
    loaded = load_scene(SCENE)
    base = Image.open(loaded.resolve(loaded.scene.base_image)).convert("RGB")
    candidate_array = np.asarray(base).copy()
    candidate_array[:, :, 0] = np.clip(candidate_array[:, :, 0] + 35, 0, 255)
    candidate = tmp_path / "candidate.png"
    Image.fromarray(candidate_array).save(candidate)

    first, _, first_metrics = render_candidate_frame(SCENE, "SLOT_01", candidate, tmp_path / "first.png")
    second, _, second_metrics = render_candidate_frame(SCENE, "SLOT_01", candidate, tmp_path / "second.png")

    assert first_metrics.changed_outside_mask == 0
    assert first_metrics.changed_inside_mask > 1000
    assert first.read_bytes() == second.read_bytes()
    assert first_metrics.output_sha256 == second_metrics.output_sha256


def test_candidate_size_must_match_canvas(tmp_path: Path) -> None:
    candidate = tmp_path / "wrong.png"
    Image.new("RGB", (512, 512), "white").save(candidate)
    try:
        render_candidate_frame(SCENE, "SLOT_01", candidate, tmp_path / "out.png")
    except ValueError as error:
        assert "770×884" in str(error)
    else:
        raise AssertionError("错误尺寸候选帧必须失败")


def test_cutout_render_stays_inside_slot_support(tmp_path: Path) -> None:
    cutout = Image.new("RGBA", (100, 300), (220, 50, 50, 0))
    alpha_array = np.zeros((300, 100), dtype=np.uint8)
    alpha_array[10:300, 20:80] = 255
    cutout.putalpha(Image.fromarray(alpha_array))
    cutout_path = tmp_path / "cutout.png"
    cutout.save(cutout_path)
    _, _, metrics = render_cutout_asset(SCENE, "SLOT_01", cutout_path, tmp_path / "cutout-result.png")
    assert metrics.changed_outside_mask == 0
    assert metrics.changed_inside_mask > 1000


def test_cutout_determinism_and_anchors(tmp_path):
    from atlas.renderer import _fit_cutout_to_slot
    cutout = Image.new("RGBA", (40, 80), (100, 60, 20, 255))
    feet, _ = _fit_cutout_to_slot(cutout, (10, 20, 40, 100), (200, 200), "feet")
    top, _ = _fit_cutout_to_slot(cutout, (10, 20, 40, 100), (200, 200), "top_left")
    center, _ = _fit_cutout_to_slot(cutout, (10, 20, 40, 100), (200, 200), "center")
    assert feet.getbbox() == (10, 40, 50, 120)
    assert top.getbbox() == (10, 20, 50, 100)
    assert center.getbbox() == (10, 30, 50, 110)
    source = tmp_path / "person.png"
    cutout.save(source)
    first, _, qa = render_cutout_asset(SCENE, "SLOT_01", source, tmp_path / "first.png")
    second, _, _ = render_cutout_asset(SCENE, "SLOT_01", source, tmp_path / "second.png")
    assert first.read_bytes() == second.read_bytes()
    assert qa.changed_outside_mask == 0


def test_real_cutout_matches_visual_regression(tmp_path):
    from atlas.renderer import render_cutout_asset
    baseline = ROOT / "fixtures/regression/slot01-final.png"
    cutout = ROOT / "fixtures/regression/brown-pants-cutout.png"
    first, _, metrics = render_cutout_asset(ROOT / "fixtures/regression/scene.json", "SLOT_01", cutout, tmp_path / "actual.png")
    assert first.read_bytes() == baseline.read_bytes()
    assert metrics.changed_outside_mask == 0
