"""以安装版真实任务的原始输入验证最新导演；隔离运行，不修改原画布或泄露凭据。"""
from __future__ import annotations

import argparse
import asyncio
import contextlib
import copy
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--data", default="D:/Program Files/SHIYIN AI/data")
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument("--task-entry", action="store_true", help="从正式任务入口完整测量故事、分镜、生图、质检与收尾，不复用已生成故事")
    parser.add_argument("--prepared", help="复用本脚本保存且经正式版本签名校验的真实方案")
    parser.add_argument("--review-image", help="配合--prepared，仅使用正式视觉终审复核现有图片，不生图")
    parser.add_argument("--vision-provider", help="仅本次隔离实测使用的已配置视觉平台；不修改安装版设置")
    parser.add_argument("--instruction", help="以新用户需求验证正式规划入口；清除旧派生方案，不手改模型返回镜头")
    parser.add_argument("--count", type=int, choices=range(1, 21), help="仅在隔离实测中设置节点图片数量")
    parser.add_argument("--layout", choices=("single-frame", "grid-2x2", "grid-3x3"), help="仅在隔离实测中设置节点版式")
    parser.add_argument("--replay-story", help="复用保存的第一阶段原始响应，仅供定位格式兼容问题；分镜仍真实调用，不修改响应内容")
    args = parser.parse_args()
    if args.review_image and (not args.prepared or args.plan_only):
        parser.error("--review-image必须配合--prepared，且不能与--plan-only组合")
    out, installed = Path(args.output).resolve(), Path(args.data).resolve()
    if (out / "results.json").exists():
        raise ValueError("实测记录已存在，请另设输出目录，避免重复调用")
    out.mkdir(parents=True, exist_ok=True)
    runtime = ROOT / ".codex-tmp/lookbook-creative" / uuid.uuid4().hex
    runtime.mkdir(parents=True)
    os.environ.update(CANVAS_DATA_DIR=str(runtime / "data"), CANVAS_PORTABLE_ROOT=str(runtime),
                      CANVAS_APP_ROOT=str(ROOT), CANVAS_DEPTH_AUTO_DOWNLOAD="0", CANVAS_DWPOSE_AUTO_DOWNLOAD="0")
    from canvas_core.secrets import DpapiProtector
    with sqlite3.connect((installed / "database/canvas.db").as_uri() + "?mode=ro", uri=True) as db:
        task = json.loads(db.execute("SELECT payload_json FROM tasks WHERE id=?", (args.task,)).fetchone()[0])
        providers = [json.loads(r[0]) for r in db.execute("SELECT payload_json FROM providers ORDER BY sort_order,id")]
        providers = [p for p in providers if p["id"] in {args.vision_provider or "ecommerce-vision", task["provider_id"]}]
        for p in providers:
            key_name = "API_PROVIDER_" + p["id"].upper().replace("-", "_") + "_KEY"
            encrypted = db.execute("SELECT encrypted_value FROM secret_values WHERE key=?", (key_name,)).fetchone()
            if encrypted:
                os.environ[key_name] = DpapiProtector().unprotect(bytes(encrypted[0]))
    spec = importlib.util.spec_from_file_location("editorial_real", ROOT / "tools/test-lookbook-editorial-real.py")
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    report = {"status": "running", "source_task": args.task, "plan_only": args.plan_only,
              "image_route": {"provider_id": task["provider_id"], "model": task["model"]},
              "method": "正式两阶段导演→版本及构图校验→正式图片路由→视觉终审；原始需求与参考不变，不人工改模型返回方案"}
    if args.task_entry:
        if args.prepared or args.replay_story or args.review_image or args.plan_only:
            parser.error("--task-entry不与方案或故事回放、仅规划、仅复核混用")
        report.update(node_defaults=True, method="正式任务入口完整计时；同一原始需求、参考、数量与平台，不回放故事或手改镜头")
    if args.review_image:
        report.update(review_image=str(Path(args.review_image).resolve()),
                      method="复用真实方案与原始参考，仅执行正式视觉终审；不规划、不生图、不修图")
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            import main as app
            app.ADMIN_DATABASE.save_providers(providers)
            if args.replay_story:
                recorded = json.loads(Path(args.replay_story).read_text(encoding="utf-8"))
                real_llm = app.canvas_llm
                replay_pending = True
                async def replay_first(request):
                    nonlocal replay_pending
                    if replay_pending:
                        if "额外返回camera_direction" not in request.system_prompt:
                            raise ValueError("第一阶段响应只能回放到故事理解阶段")
                        replay_pending = False
                        return {"text": recorded["text"], "raw_usage": recorded.get("usage")}
                    return await real_llm(request)
                app.canvas_llm = replay_first
                report["replayed_story"] = {"source": str(Path(args.replay_story).resolve()), "original_timing": recorded.get("timing"),
                                            "note": "第一阶段为原始响应回放，其本轮耗时不代表真实模型耗时；后续分镜/生图/终审真实调用"}
            original_generate = app.generate_ai_image
            async def capture_image(prompt, size, quality, model, reference_images=None, provider_id="comfly", **kwargs):
                runner.save(out / "actual-image-request.json", {"prompt": prompt, "size": size, "model": model,
                    "references": reference_images, "lookbook_instruction_last": any(ref.get("lookbook_role") for ref in reference_images or [])})
                result = await original_generate(prompt, size, quality, model, reference_images, provider_id, **kwargs)
                runner.save(out / "image-response-summary.json", {"type": result[0].get("type"), "raw_keys": list(result[1]) if isinstance(result[1], dict) else []})
                return result
            app.generate_ai_image = capture_image
            if args.vision_provider:
                vision = next(p for p in providers if p["id"] == args.vision_provider)
                route = {"provider_id": vision["id"], "provider_name": vision.get("name", vision["id"]), "model": vision["chat_models"][0]}
                app.configured_ecommerce_vision_route = lambda: route
            source = task["request"]
            snapshot = {k: copy.deepcopy(source[k]) for k in ("operation", "inputs", "aspect_ratio", "resolution", "size", "quality", "count")}
            snapshot["options"] = {k: copy.deepcopy(v) for k, v in source["options"].items()
                                   if k not in app.LOOKBOOK_DERIVED_OPTION_KEYS and k != "lookbook_context_signature"}
            if args.prepared:
                snapshot = json.loads(Path(args.prepared).read_text(encoding="utf-8"))["snapshot"]
            if args.instruction:
                snapshot["options"] = {k: v for k, v in snapshot["options"].items()
                                       if k not in app.LOOKBOOK_DERIVED_OPTION_KEYS and k != "lookbook_context_signature"}
                snapshot["options"]["instruction"] = args.instruction
                report.update(instruction=args.instruction, method="同一原始参考，使用指定的新用户需求；正式两阶段规划、生图与终审，不手改模型镜头")
            if args.count is not None:
                snapshot["count"] = args.count
                snapshot["options"]["lookbook_manual_overrides"] = {**snapshot["options"].get("lookbook_manual_overrides", {}), "count": args.count}
            if args.layout:
                snapshot["options"]["lookbook_layout_selection"] = {"preset_id": args.layout}
            if args.count is not None or args.layout:
                # 模拟用户改变控件后重新创作，不能沿用旧故事或旧分镜。
                snapshot["options"] = {k: v for k, v in snapshot["options"].items()
                                       if k not in app.LOOKBOOK_DERIVED_OPTION_KEYS and k != "lookbook_context_signature"}
                report.update(count=args.count, layout=args.layout,
                              method="原始参考及所选风格不变，使用指定数量/版式进行隔离实测；正式故事、分镜、生图与终审，不改安装版数据或模型返回镜头")
            for index, ref in enumerate(snapshot["inputs"], 1):
                prefix, filename = ref["url"].rsplit("/", 1)
                is_output = prefix.endswith("output")
                original = installed / ("media/generated" if is_output else "media/input") / filename
                target = Path(os.fspath(app.OUTPUT_OUTPUT_DIR if is_output else app.OUTPUT_INPUT_DIR)) / filename
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(original, target)
                shutil.copy2(original, out / f"reference-{index}{original.suffix}")
            runner.save(out / "input.json", snapshot)
            asyncio.run(runner.run(app, snapshot, out, report))
            quality = report.get("quality") or {}
            if (quality.get("final") or quality).get("passed") is False:
                report["status"] = "quality-failed"
                runner.save(out / "results.json", report)
    except Exception as exc:
        reason = str(exc)
        for p in providers:
            secret = os.environ.get("API_PROVIDER_" + p["id"].upper().replace("-", "_") + "_KEY", "")
            if secret:
                reason = reason.replace(secret, "[redacted]")
        report.update(status="failed", error=reason[:1500])
        runner.save(out / "results.json", report)
    finally:
        for p in providers:
            os.environ.pop("API_PROVIDER_" + p["id"].upper().replace("-", "_") + "_KEY", None)
    print(json.dumps(report, ensure_ascii=False))
    return int(report["status"] in {"failed", "quality-failed"})


if __name__ == "__main__":
    raise SystemExit(main())
