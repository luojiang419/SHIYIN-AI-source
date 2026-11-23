from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from atlas.masking import segment_person_crop


def canonicalize_reference(source: Path, target: Path) -> None:
    image = Image.open(source).convert("RGB")
    if image.size == (770, 884):
        canonical = image
    elif image.size == (769, 884):
        canonical = Image.new("RGB", (770, 884))
        canonical.paste(image, (0, 0))
        canonical.paste(image.crop((768, 0, 769, 884)), (769, 0))
    else:
        raise ValueError(f"未知参考图尺寸：{image.size}")
    target.parent.mkdir(parents=True, exist_ok=True)
    canonical.save(target, format="PNG", optimize=False, compress_level=9)


def create_rect_mask(size: tuple[int, int], bbox: tuple[int, int, int, int], target: Path) -> None:
    x, y, width, height = bbox
    mask = Image.new("L", size, 0)
    mask.paste(255, (x, y, x + width, y + height))
    target.parent.mkdir(parents=True, exist_ok=True)
    mask.save(target, format="PNG")


def main() -> None:
    parser = argparse.ArgumentParser(description="建立 Collage-03 规范化底图与人物 Mask")
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--template-dir", default=Path("templates/collage-03"), type=Path)
    args = parser.parse_args()
    reference = args.template_dir / "reference.png"
    canonicalize_reference(args.source, reference)
    mask = args.template_dir / "masks" / "slot-01.png"
    segment_person_crop(reference, (289, 59, 239, 548), args.model, mask, threshold=0.45)
    rectangle_slots = {
        "02": (48, 143, 258, 356),
        "03": (519, 160, 236, 403),
        "04": (488, 91, 176, 228),
        "05": (25, 560, 226, 324),
        "06": (249, 610, 495, 104),
        "07": (254, 727, 153, 145),
        "08": (420, 726, 153, 146),
        "09": (588, 727, 153, 146),
    }
    for slot_id, bbox in rectangle_slots.items():
        create_rect_mask((770, 884), bbox, args.template_dir / "masks" / f"slot-{slot_id}.png")
    print(reference.resolve())
    print(mask.resolve())


if __name__ == "__main__":
    main()
