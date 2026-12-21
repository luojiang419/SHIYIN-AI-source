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
