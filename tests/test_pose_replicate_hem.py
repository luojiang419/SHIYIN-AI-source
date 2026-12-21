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


def test_shadow_and_fingertip_remain_separate():
    from canvas_core.pose_replicate_hem import edge_blend, refine_outline

    target = np.full((160, 160, 3), 151, np.uint8)
    target[:95, 60:95] = (222, 148, 138)
    target[95:102, 62:93] = (43, 41, 42)
    coarse = np.full((160, 160), 255, np.uint8)
    coarse[:103, 60:95] = 0
    matte = refine_outline(target, coarse)
    patch = np.full_like(target, (103, 144, 190))
    out = edge_blend(
        target, matte, patch, np.full_like(matte, 255), np.zeros_like(matte)
    )
    assert np.array_equal(out[:95, 60:95], target[:95, 60:95])
    assert out[98, 75, 2] < 75
    assert out[98, 75, 2] > out[98, 75, 0]
    assert np.array_equal(out[matte == 0], target[matte == 0])


def test_cuff_stitches_follow_both_original_hems():
    from canvas_core.pose_replicate_hem import restore_cuffs

    m = pants(720)
    ref = np.full((*m.shape, 3), (94, 136, 182), np.uint8)
    out = ref.copy()
    ref[709:711, 140:330] = 150
    ref[719:721, 370:560] = 150
    assert len(restore_cuffs(out, ref, m, m, 1)) == 2
    assert np.any(out[707:713, 160:310, 0] > 94)
    assert np.any(out[717:723, 390:540, 0] > 94)
    assert np.all(out[m == 0, 0] == 94)
    assert np.all(out[:650, :, 0] == 94)


def test_product_leg_replaces_extra_seam_and_keeps_original_frame():
    from canvas_core.pose_replicate_hem import replace_legs

    m = pants(720)
    ref = np.full((*m.shape, 3), (94, 136, 182), np.uint8)
    ref[400:, 408:412] = (70, 110, 165)
    cv2.circle(ref, (230, 560), 15, (244, 244, 244), -1)
    out = np.full_like(ref, 122)
    out[420:, 440:444] = 10
    prior = out.copy()
    audit = replace_legs(out, ref, m, m, prior)
    assert len(audit) == 2 and all(item["full_weight"] for item in audit)
    assert np.all(out[510:700, 440:444] == (94, 136, 182))
    assert np.all(out[510:700, 410, 0] < 80)
    assert out[570, 230, 0] > 230
    assert np.array_equal(out[m == 0], prior[m == 0])
    assert np.array_equal(out[:350], prior[:350])


def test_unresolved_second_leg_does_not_apply_first_leg():
    from canvas_core.pose_replicate_hem import replace_legs

    m = pants(720)
    incomplete = m.copy()
    incomplete[350:, 370:] = 0
    out = np.full((*m.shape, 3), 123, np.uint8)
    assert replace_legs(out, np.zeros_like(out), m, incomplete, out.copy()) is None
    assert np.all(out == 123)


def test_match_leg_tone_spreads_light_step_and_carries_weave():
    from canvas_core.pose_replicate_hem import match_leg_tone

    h, w = 600, 140
    base = np.full((h, w, 3), (70, 108, 158), np.uint8)
    donor = base + 44
    weight = np.zeros((h, w), np.float32)
    weight[70:] = 1
    grain = np.full_like(weight, 12)
    grain[:, ::2] = -12
    offset = match_leg_tone(
        base, donor, weight >= 0, np.ones_like(weight), weight, grain
    )
    mixed = base[:, :, 0] + 44 * weight
    mixed[: len(offset)] += offset[:, :, 0]
    assert abs(mixed[70].mean() - mixed[69].mean()) < 2
    assert mixed[75].std() > 10
    assert np.all(mixed[205:] == 114)


def test_weave_balance_reduces_contrast_gap_without_changing_print_and_skin():
    from canvas_core.pose_replicate_hem import balance_weave

    rgb = np.full((300, 400, 3), (100, 140, 180), np.int16)
    rgb[:, ::2] += 9
    rgb[:, 200::2] += 45
    rgb[115:170, 170:215] = 245
    rgb[:, 80:105] = (210, 140, 112)
    rgb = rgb.astype(np.uint8)
    before = rgb.copy()
    mask = np.full(rgb.shape[:2], 255, np.uint8)
    mask[:40] = 0
    balance_weave(rgb, mask)
    assert np.array_equal(rgb[:40], before[:40])
    assert np.array_equal(rgb[:, 80:105], before[:, 80:105])
    assert np.all(rgb[115:170, 170:215] == 245)
    assert rgb[70:, 10:60, 0].std() > 7
    assert rgb[70:, 270:360, 0].std() < 20


def test_crotch_shadow_is_local_and_preserves_gap_and_weave():
    from canvas_core.pose_replicate_hem import soften_crotch

    m = pants(720)
    m[350:400, 330:370] = 255
    m[350:400, 347:353] = 0
    rgb = np.full((*m.shape, 3), (98, 145, 191), np.uint8)
    rgb[325:382, 333:367] = (25, 43, 72)
    rgb[325:382, 334:367:2] += 16
    rgb[m == 0] = 255
    before = rgb.copy()
    assert soften_crotch(rgb, m, before, m) == [350, 350, 55]
    assert 80 < rgb[340, 341, 1] < 145
    assert abs(int(rgb[340, 342, 1]) - int(rgb[340, 341, 1]) - 16) <= 1
    assert np.array_equal(rgb[m == 0], before[m == 0])
    assert np.array_equal(rgb[:295], before[:295])
    assert np.array_equal(rgb[460:], before[460:])


def test_crotch_skips_normal_shading_or_uncertain_gap():
    from canvas_core.pose_replicate_hem import soften_crotch

    m = pants(720)
    rgb = np.full((*m.shape, 3), (98, 145, 191), np.uint8)
    assert soften_crotch(rgb, m, rgb, m) is None
    m[350:400, 330:370] = 255
    m[350:400, 347:353] = 0
    rgb[330:350, 330:370] = (79, 119, 155)
    before = rgb.copy()
    assert soften_crotch(rgb, m, before, m) is None
    assert np.array_equal(rgb, before)


def test_same_cut_is_scale_independent_but_rejects_long_to_short():
    from canvas_core.pose_replicate_pants import _similar_cut

    long = pants(810)
    short = pants(370)
    assert _similar_cut(long, cv2.resize(long, (350, 450)))
    assert not _similar_cut(long, short)
    assert not _similar_cut(short, long)


def test_clothing_mask_recovers_small_embroidery_and_preserves_gap():
    from canvas_core.pose_replicate_pants import _finish_edges

    m = pants(720)
    m[687:695, 223:229] = 0
    rgb = np.full((*m.shape, 3), 238, np.uint8)
    rgb[m > 0] = (90, 80, 55)
    alpha = _finish_edges(rgb, m)
    assert alpha[690, 225] > 200
    assert not alpha[600:, 345:355].any()


def test_reference_print_transfers_without_painting_legs_or_background():
    from canvas_core.pose_replicate_pants import _render

    pose, ref, gen = pants(720), pants(775), pants(765)
    original = np.full((*pose.shape, 3), 222, np.uint8)
    reference = np.full_like(original, (130, 32, 21))
    reference[:, 202:264] = (218, 195, 100)
    generated = np.full_like(original, (85, 123, 95))
    out, audit = _render(original, reference, generated, pose, ref, gen)
    assert audit["coverage"] > 0.95
    assert np.array_equal(out[pose == 0], original[pose == 0])
    assert out[510, 230, 1] > 145
    assert out[510, 465, 1] < 70


def test_raised_leg_requires_different_cuff_levels():
    from canvas_core.pose_replicate_pants import _raised_leg

    m = pants(720)
    assert not _raised_leg(m)
    m[610:, :340] = 0
    assert _raised_leg(m)


def test_side_fit_keeps_same_color_sleeve_near_waist():
    from canvas_core.pose_replicate_pants import _side_fit

    mask = pants(720)
    mask[610:, :340] = 0
    pose = np.full((*mask.shape, 3), 244, np.uint8)
    pose[mask > 0] = (105, 50, 90)
    gen = pose.copy()
    gen[mask > 0] = (25, 70, 40)
    gen[90:200, 500:560] = (105, 50, 90)
    out, _ = _side_fit(pose, gen, gen, mask, mask, mask)
    assert np.array_equal(out[120, 540], pose[120, 540])
    assert np.array_equal(out[120, 240], gen[120, 240])


def test_wrong_generator_color_does_not_show_through_occluded_reference():
    from canvas_core.pose_replicate_pants import _render

    mask = pants(720)
    ref = mask.copy()
    ref[380:475, 205:260] = 0
    original = np.full((*mask.shape, 3), (20, 40, 185), np.uint8)
    reference = np.full_like(original, (215, 66, 50))
    reference[ref == 0] = 240
    out, _ = _render(original, reference, original, mask, ref, mask)
    assert out[400:460, 212:245, 2].max() < 90


def test_overlapping_legs_are_not_split_along_an_invented_seam():
    from canvas_core.pose_replicate_pants import _overlapping_legs

    mask = pants(780)
    assert not _overlapping_legs(mask)
    mask[350:780, 320:380] = 255
    assert _overlapping_legs(mask)


def test_dark_cuff_protects_patterned_shoes_and_keeps_isolated_embroidery():
    from canvas_core.pose_replicate_pants import _exclude_footwear

    mask = pants(720) // 255
    rgb = np.full((*mask.shape, 3), 220, np.uint8)
    rgb[mask > 0] = 25
    rgb[600:607, 190:198] = 235
    yy, xx = np.indices((50, 90))
    rgb[680:730, 182:272] = np.where(((xx // 6 + yy // 6) % 2)[..., None], 25, 225)
    _exclude_footwear(rgb, mask)
    assert not mask[692:715, 196:260].any()
    assert mask[600:607, 190:198].all()


def test_arm_connected_skin_is_preserved_without_erasing_isolated_print():
    from canvas_core.pose_replicate_pants import _protect_fingers

    alpha = pants(750)
    rgb = np.full((*alpha.shape, 3), (45, 60, 90), np.uint8)
    seeds = np.zeros_like(alpha)
    seeds[95:180, 102:123] = 1
    rgb[80:210, 100:130] = (167, 96, 73)
    rgb[192:216, 114:178] = (167, 96, 73)
    rgb[280:306, 340:362] = (167, 96, 73)
    _protect_fingers(rgb, alpha, seeds)
    assert alpha[202, 165] == 0
    assert alpha[290, 350] == 255


def test_footwear_color_is_removed_from_generated_mask_only_at_edge():
    from canvas_core.pose_replicate_pants import _trim_foreign_edge

    src = pants(720) // 255
    ref = np.full((*src.shape, 3), (67, 71, 100), np.uint8)
    tex = ref.copy()
    tex[707:730, 186:238] = 210
    tex[590:608, 186:238] = 210
    result = _trim_foreign_edge(tex, src, ref, src * 255)
    assert result[715, 210] == 0
    assert result[600, 210] == 1


def test_flow_ignores_print_pinhole_but_preserves_real_occlusion():
    from canvas_core.pose_replicate_pants import _alignment_mask, _regularize_flow

    mask = pants(750) // 255
    mask[240:255, 310:318] = 0
    mask[330:480, 190:245] = 0
    out = _alignment_mask(mask)
    assert out[244, 315] and not out[350, 205] and not out[700, 350]
    assert mask[244, 315] == 0
    flow = np.zeros((180, 180, 2), np.float32)
    flow[75:100, 75:100] = 55
    fixed = _regularize_flow(flow)
    assert np.abs(np.diff(fixed, axis=0)).max() < 0.5


def test_before_alignment_bright_sleeve_is_excluded_but_small_print_remains():
    from canvas_core.pose_replicate_pants import _exclude_bright_sleeve

    garment = pants(720) // 255
    rgb = np.full((*garment.shape, 3), 40, np.uint8)
    rgb[20:230, 350:415] = 233
    rgb[270:290, 185:205] = 248
    result = _exclude_bright_sleeve(rgb, garment)
    assert result[180, 380] == 0
    assert result[280, 190] == 1
    assert garment[180, 380] == 1
