from pathlib import Path

import pytest

from atlas.scene import load_scene

ROOT = Path(__file__).resolve().parents[1]


def test_scene_has_nine_unique_slots() -> None:
    loaded = load_scene(ROOT / "templates/collage-03/scene.json")
    assert loaded.scene.canvas.width == 770
    assert loaded.scene.canvas.height == 884
    assert len(loaded.scene.slots) == 9
    assert len({slot.slot_id for slot in loaded.scene.slots}) == 9


def test_missing_slot_is_explicit() -> None:
    loaded = load_scene(ROOT / "templates/collage-03/scene.json")
    with pytest.raises(KeyError, match="未知槽位"):
        loaded.scene.slot("SLOT_99")
