import cv2
import numpy as np

from canvas_core.pose_replicate_hem import fit, profile, weave


def pants(end):
    m = np.zeros((900, 700), np.uint8)
    m[90:350, 140:560] = 255
    m[350:end, 140:330] = 255
    m[350 : end + 10, 370:560] = 255
    return m


def test_preserve_both_hems_and_occlusions():
    old, new = pants(720), pants(770)
    old[200:300, 400:430] = 0
    target = np.full((*old.shape, 3), 151, np.uint8)
    gen = np.zeros_like(target)
    gen[new > 0] = (91, 133, 192)
    result = fit(target, old, gen, new, np.ones((80, 80), np.float32))
    assert np.array_equal(result[old == 0], target[old == 0])
    assert np.all(result[old > 0, 2] > 180)
    assert np.flatnonzero(result[:, 250, 2] > 180)[-1] == 719
    assert np.flatnonzero(result[:, 450, 2] > 180)[-1] == 729


def test_require_print_and_directional_weave():
    m = pants(720)
    rgb = np.full((*m.shape, 3), (90, 139, 195), np.uint8)
    assert profile(m, rgb) is None
    assert weave(rgb, cv2.boundingRect(m), 1) is None
    for x in range(160, 550, 35):
        for y in range(120, 700, 40):
            cv2.circle(rgb, (x, y), 6, (243, 245, 246), -1)
    assert profile(m, rgb)
    m[350:720, 330:370] = 255
    assert profile(m, rgb) is None


def test_fly_recovers_stitches_only_inside_aligned_panel():
    from canvas_core.pose_replicate_hem import restore_fly

    box = (0, 0, 800, 1200)
    ref = np.full((1200, 800, 3), (92, 140, 190), np.uint8)
    for x, y in [(365, 89), (390, 164), (455, 160), (369, 230), (404, 287), (465, 295)]:
        cv2.circle(ref, (x, y), 12, (241, 245, 248), -1)
    cv2.line(ref, (345, 55), (345, 328), (45, 82, 130), 5)
    base = ref.copy()
    for y in range(125, 285, 6):
        cv2.line(ref, (419, y), (419, y + 3), (215, 219, 231), 1)
    mask = np.full(base.shape[:2], 255, np.uint8)
    mask[150:173, 415:428] = 0
    out = base.copy()
    assert restore_fly(out, ref, mask, box, box, 1)
    assert out[190:250, 418:421, 0].max() > 160
    assert np.array_equal(out[mask == 0], base[mask == 0])
    assert np.array_equal(out[350:], base[350:])
    assert np.array_equal(out[:, :300], base[:, :300])

    for invalid, visible in [(base, mask * 0), (np.full_like(base, 125), mask)]:
        before = invalid.copy()
        assert restore_fly(invalid, ref, visible, box, box, 1) is None
        assert np.array_equal(invalid, before)


def test_mismatched_crop_does_not_return_raw_image(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace

    import pytest
    import main
    from canvas_core import pose_replicate_color, pose_replicate_hem

    source = tmp_path / "source.png"
    source.touch()
    monkeypatch.setattr(main, "output_file_from_url", lambda url: str(source))
    monkeypatch.setattr(
        pose_replicate_color,
        "match_reference_denim_color",
        lambda *args: {"status": "skipped"},
    )
    monkeypatch.setattr(
        pose_replicate_hem, "lock_printed_denim", lambda *args: {"status": "rejected"}
    )
    payload = SimpleNamespace(
        operation="pose_replicate",
        reference_images=[
            SimpleNamespace(role=role, url="/" + role)
            for role in ("target_image", "pose_reference", "control_map")
        ],
        prompt_context={"prompt_source": "fixed-template", "control_mode": "depth"},
    )
    with pytest.raises(main.HTTPException) as exc:
        asyncio.run(
            main.apply_pose_fabric_enhancement(payload, {"images": ["/raw.png"]})
        )
    assert exc.value.status_code == 422
