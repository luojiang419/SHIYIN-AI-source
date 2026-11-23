from __future__ import annotations

import argparse
import json
from dataclasses import asdict

from .masking import create_person_cutout, segment_person_crop
from .renderer import render_candidate_frame, render_cutout_asset


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Atlas 精准替换验证工具")
    commands = parser.add_subparsers(dest="command", required=True)

    render = commands.add_parser("render", help="把候选帧限制合成到指定槽位")
    render.add_argument("--scene", required=True)
    render.add_argument("--slot", required=True)
    render.add_argument("--candidate", required=True)
    render.add_argument("--output", required=True)
    render.add_argument("--feather", type=float)
    render.add_argument("--grow", type=int)

    cutout_render = commands.add_parser("render-cutout", help="把透明人物按槽位锚点合成到模板")
    cutout_render.add_argument("--scene", required=True)
    cutout_render.add_argument("--slot", required=True)
    cutout_render.add_argument("--cutout", required=True)
    cutout_render.add_argument("--output", required=True)
    cutout_render.add_argument("--inpaint-radius", type=float, default=5.0)

    cutout = commands.add_parser("cutout", help="从 ShiyingAI 单人生成图提取透明人物")
    cutout.add_argument("--image", required=True)
    cutout.add_argument("--model", required=True)
    cutout.add_argument("--output", required=True)
    cutout.add_argument("--threshold", type=float, default=0.45)
    cutout.add_argument("--leg-gap-cleanup", action="store_true")

    mask = commands.add_parser("segment", help="从槽位裁切生成 PPHumanSeg Mask")
    mask.add_argument("--image", required=True)
    mask.add_argument("--bbox", nargs=4, type=int, required=True, metavar=("X", "Y", "W", "H"))
    mask.add_argument("--model", required=True)
    mask.add_argument("--output", required=True)
    mask.add_argument("--threshold", type=float, default=0.45)
    return parser


def main() -> None:
    args = build_parser().parse_args()
    if args.command == "segment":
        output = segment_person_crop(args.image, tuple(args.bbox), args.model, args.output, args.threshold)
        print(output)
        return
    if args.command == "cutout":
        output = create_person_cutout(args.image, args.model, args.output, args.threshold, args.leg_gap_cleanup)
        print(output)
        return
    if args.command == "render-cutout":
        output, manifest, metrics = render_cutout_asset(
            args.scene,
            args.slot,
            args.cutout,
            args.output,
            inpaint_radius=args.inpaint_radius,
        )
        print(json.dumps({"output": str(output), "manifest": str(manifest), "qa": asdict(metrics)}, ensure_ascii=False, indent=2))
        return
    output, manifest, metrics = render_candidate_frame(
        args.scene,
        args.slot,
        args.candidate,
        args.output,
        feather_px=args.feather,
        grow_px=args.grow,
    )
    print(json.dumps({"output": str(output), "manifest": str(manifest), "qa": asdict(metrics)}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
