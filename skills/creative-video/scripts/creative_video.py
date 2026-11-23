"""创意视频技能命令入口。AI 助手提供结构化创意，脚本执行可恢复工具步骤。"""
from __future__ import annotations

import argparse
import asyncio
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time

from common import SKILL_ROOT, operation_lock, read_json, require_external_output, write_json


def project_path(value: str) -> Path:
    path = require_external_output(Path(value))
    path.mkdir(parents=True, exist_ok=True)
    return path


def load_plan(project: Path) -> dict:
    data = read_json(project / 'project.json')
    if not data:
        raise ValueError('项目尚未初始化，请先使用 init --plan。')
    return data


def save_plan(project: Path, plan: dict):
    write_json(project / 'project.json', plan)


def input_path(project: Path, name: str) -> Path:
    path = (project / name).resolve()
    if path != project and project not in path.parents:
        raise ValueError('项目资源必须位于作品目录内；初始化时会复制外部资源。')
    return path


def sha_file(path: Path) -> str:
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest() if hasattr(hashlib, 'file_digest') else hashlib.sha256(handle.read()).hexdigest()


def creative_hash(plan: dict, project: Path) -> str:
    content = {k: plan.get(k) for k in ['style', 'width', 'height', 'fps', 'voice', 'rate', 'voice_enabled', 'target_duration', 'music_volume', 'sand_transition', 'transition_seconds']}
    for key in ['music', 'audio']:
        if plan.get(key):
            content[key] = sha_file(input_path(project, plan[key]))
    content['shots'] = []
    for shot in plan['shots']:
        item = {k: shot.get(k) for k in ['id', 'prompt', 'narration', 'duration']}
        for field in ['image', 'references']:
            names = shot.get(field, []) if field == 'references' else [shot.get(field)]
            items = []
            for ref in names:
                filename = ref.get('path') if isinstance(ref, dict) else ref
                if filename and input_path(project, filename).is_file():
                    entry = {'sha256': sha_file(input_path(project, filename))}
                    if isinstance(ref, dict):
                        entry.update({k: ref.get(k) for k in ['role', 'instruction']})
                    items.append(entry)
            item[field] = items
        content['shots'].append(item)
    return hashlib.sha256(json.dumps(content, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def check_approved(plan: dict, project: Path):
    if not plan.get('approved_hash') or plan['approved_hash'] != creative_hash(plan, project):
        raise ValueError('素材/需求未确认或已发生变化。请展示当前素材，获得用户确认后执行 approve。')


def initialize(args):
    project = project_path(args.project)
    if (project / 'project.json').exists():
        raise ValueError('作品目录已有项目，不覆盖；请使用新的目录或继续已有项目。')
    source = Path(args.plan).expanduser().resolve()
    plan = read_json(source)
    if not isinstance(plan, dict) or not isinstance(plan.get('shots'), list) or not 1 <= len(plan['shots']) <= 60:
        raise ValueError('plan 必须包含 1–60 个 shots。')
    plan['schema_version'] = 1
    plan.setdefault('style', 'whiteboard')
    if plan['style'] not in {'whiteboard', 'sand'}:
        raise ValueError('style 必须为 whiteboard 或 sand。')
    plan.setdefault('sand_transition', 'overlap')
    plan.setdefault('transition_seconds', 1.6)
    if plan['sand_transition'] not in {'overlap', 'clear'} or not .3 <= float(plan['transition_seconds']) <= 4:
        raise ValueError('沙画转场模式为 overlap/clear，时长需为 0.3–4 秒。')
    for key, default in [('width', 1280), ('height', 720), ('fps', 24)]:
        plan[key] = int(plan.get(key, default))
    if any(plan[k] % 2 or not 160 <= plan[k] <= 3840 for k in ['width', 'height']) or not 8 <= plan['fps'] <= 60:
        raise ValueError('画幅需为 160–3840 范围内的偶数，FPS 需为 8–60。')
    plan.setdefault('voice', 'zh-CN-XiaoxiaoNeural')
    plan.setdefault('rate', '+0%')
    plan.setdefault('voice_enabled', True)
    plan.setdefault('music_volume', .12)
    if not 0 <= float(plan['music_volume']) <= 1:
        raise ValueError('music_volume 需要在 0–1 之间。')
    (project / 'inputs').mkdir(exist_ok=True)
    count = 0
    def imported(value):
        nonlocal count
        path = Path(value).expanduser()
        if not path.is_absolute():
            path = source.parent / path
        path = path.resolve(strict=True)
        count += 1
        name = f'inputs/{count:03}-{path.name}'
        shutil.copy2(path, project / name)
        return name
    ids = set()
    for index, shot in enumerate(plan['shots']):
        for derived in ['image_job', 'voice', 'voice_metadata', 'voice_duration', 'effective_duration']:
            shot.pop(derived, None)
        shot.setdefault('id', f'shot-{index + 1:03}')
        if not re.fullmatch('[a-zA-Z0-9_-]{1,64}', shot['id']) or shot['id'] in ids:
            raise ValueError('镜头 ID 重复或格式无效。')
        ids.add(shot['id'])
        shot.setdefault('duration', 5.0)
        shot['duration'] = float(shot['duration'])
        if not 2 <= shot['duration'] <= 180:
            raise ValueError('镜头时长应为 2–180 秒。')
        if not shot.get('prompt') and not shot.get('image'):
            raise ValueError('每个镜头需要 prompt 或已有 image。')
        shot['references'] = [{**ref, 'path': imported(ref['path'])} if isinstance(ref, dict) else {'path': imported(ref), 'role': 'reference'}
                              for ref in shot.get('references', [])]
        if shot.get('image'):
            shot['image'] = imported(shot['image'])
    for field in ['audio', 'music']:
        if plan.get(field):
            plan[field] = imported(plan[field])
    plan.pop('approved_hash', None)
    save_plan(project, plan)
    return {'status': 'initialized', 'project': str(project), 'style': plan['style'], 'shots': len(plan['shots'])}


def generate_images(args):
    from PIL import Image, ImageDraw
    from shiyin_client import ShiyinClient, direct_image
    project = project_path(args.project)
    plan = load_plan(project)
    client = None
    done = []
    if args.shot and not any(s['id'] == args.shot for s in plan['shots']):
        raise ValueError('指定镜头不存在。')
    for shot in plan['shots']:
        if args.shot and shot['id'] != args.shot:
            continue
        image = input_path(project, shot['image']) if shot.get('image') else project / 'assets' / (shot['id'] + '.png')
        if args.regenerate:
            image = project / 'assets' / (shot['id'] + f'-{time.time_ns()}.png')
            if not shot.get('prompt'):
                raise ValueError('重绘已有图片前，请先在该镜头填写 prompt，说明要保留和修改的内容。')
        if image.is_file() and not args.regenerate:
            with Image.open(image) as check:
                check.verify()
            shot['image'] = str(image.relative_to(project)).replace('\\', '/')
            done.append(shot['id'])
            continue
        image.parent.mkdir(parents=True, exist_ok=True)
        job = shot.get('image_job') or {}
        if args.regenerate:
            job = {}
        if job.get('status') in {'unknown', 'submitting'} and not args.retry_unknown:
            raise ValueError(f"{shot['id']} 上次提交状态未知；请先在软件生成记录核对。确认需要重提时使用 --retry-unknown。")
        if job.get('status') == 'failed' and not args.retry_failed:
            raise ValueError(f"{shot['id']} 上次生成失败；确认后用 --retry-failed 重试该失败项。")
        refs = [{**ref, 'path': input_path(project, ref['path'])} if isinstance(ref, dict) else {'path': input_path(project, ref), 'role': 'reference'}
                for ref in shot.get('references', [])]
        download_target = image.with_name(image.stem + '.download.png')
        style = ('warm beige paper, clean dark hand-drawn outlines, coherent sparse colors, no text, no watermark' if plan['style'] == 'whiteboard'
                 else 'sand art composition, warm backlit sand table, strong recognizable silhouettes, organic granular edges, no text, no watermark')
        prompt = f"{shot['prompt']}\nVisual treatment: {style}. Use each reference only for its declared role. Preserve identity/product details where requested; style-only references must not replace the product. Aspect ratio {plan['width']}:{plan['height']}."
        if args.backend == 'direct':
            direct_image(prompt, download_target, args.api_base, args.model, refs)
        else:
            client = client or ShiyinClient(args.shiyin_root, start_app=args.start_app)
            if not job.get('task_id') or job.get('status') == 'failed' or args.retry_unknown:
                shot['image_job'] = {'status': 'submitting', 'started_at': time.time()}
                save_plan(project, plan)
                try:
                    result = client.submit(prompt, refs, f"{plan['width']}x{plan['height']}", args.provider, args.model)
                except Exception:
                    shot['image_job']['status'] = 'unknown'
                    save_plan(project, plan)
                    raise
                job = shot['image_job'] = {'status': 'queued', 'task_id': result['task_id'], 'provider': result.get('provider_id'), 'model': result.get('model')}
                save_plan(project, plan)
            deadline = time.monotonic() + args.timeout
            while time.monotonic() < deadline:
                result = client.poll(job['task_id'])
                job['status'] = result['status']
                save_plan(project, plan)
                if result['status'] == 'succeeded':
                    urls = (result.get('result') or {}).get('images') or []
                    if not urls:
                        raise RuntimeError('图片任务成功但没有返回图片，请在软件生成记录核对。')
                    url = urls[0].get('url') if isinstance(urls[0], dict) else urls[0]
                    client.download(url, download_target)
                    break
                if result['status'] in {'failed', 'cancelled'}:
                    job['status'] = 'failed'
                    save_plan(project, plan)
                    raise RuntimeError(f"{shot['id']} 图片任务失败：{result.get('error', '请查看软件生成记录')}")
                time.sleep(2)
            else:
                raise RuntimeError('图片任务仍在排队，任务 ID 已保存；再次执行 images 将继续查询，不会重新提交。')
        with Image.open(download_target) as raw:
            normalized = raw.convert('RGB')
        normalized.save(download_target, format='PNG')
        download_target.replace(image)
        shot['image'] = str(image.relative_to(project)).replace('\\', '/')
        done.append(shot['id'])
        save_plan(project, plan)
    thumbs = []
    for shot in plan['shots']:
        if shot.get('image'):
            with Image.open(input_path(project, shot['image'])) as raw:
                rgba = raw.convert('RGBA')
                matte = Image.new('RGBA', rgba.size, '#f5ebd7')
                matte.alpha_composite(rgba)
                raw = matte.convert('RGB')
                raw.thumbnail((320, 200))
                tile = Image.new('RGB', (340, 235), '#f5ebd7')
                tile.paste(raw, ((340 - raw.width) // 2, 5))
                ImageDraw.Draw(tile).text((12, 212), shot['id'], fill='#333333')
                thumbs.append(tile)
    if thumbs:
        columns = min(3, len(thumbs))
        sheet = Image.new('RGB', (columns * 340, ((len(thumbs) + columns - 1) // columns) * 235), '#f5ebd7')
        for i, tile in enumerate(thumbs):
            sheet.paste(tile, ((i % columns) * 340, (i // columns) * 235))
        (project / 'outputs').mkdir(exist_ok=True)
        sheet.save(project / 'outputs/contact-sheet.jpg')
    save_plan(project, plan)
    return {'status': 'assets_ready', 'shots': done, 'contact_sheet': str(project / 'outputs/contact-sheet.jpg')}


def approve(args):
    project = project_path(args.project)
    plan = load_plan(project)
    for shot in plan['shots']:
        if not shot.get('image') or not input_path(project, shot['image']).is_file():
            raise ValueError('还有镜头缺少图片，不能确认。')
    plan['approved_hash'] = creative_hash(plan, project)
    plan['approved_at'] = time.time()
    save_plan(project, plan)
    return {'status': 'approved', 'hash': plan['approved_hash']}


def generate_voice(args):
    from media import duration, speak
    project = project_path(args.project)
    plan = load_plan(project)
    check_approved(plan, project)
    for shot in plan['shots']:
        if not plan.get('audio') and plan.get('voice_enabled', True) and shot.get('narration', '').strip():
            target = project / 'audio' / (shot['id'] + '.mp3')
            record = asyncio.run(speak(shot['narration'], plan['voice'], plan['rate'], target))
            shot['voice'] = str(target.relative_to(project)).replace('\\', '/')
            shot['voice_metadata'] = record
            shot['voice_duration'] = record['duration']
            shot['effective_duration'] = max(shot['duration'], record['duration'] + .6)
            save_plan(project, plan)
            time.sleep(.35)
        else:
            shot['effective_duration'] = shot['duration']
    if plan.get('audio'):
        audio_seconds = duration(input_path(project, plan['audio']))
        specified = sum(s['effective_duration'] for s in plan['shots'])
        if specified < audio_seconds:
            plan['shots'][-1]['effective_duration'] += audio_seconds - specified
    total = sum(s['effective_duration'] for s in plan['shots'])
    target = float(plan.get('target_duration') or 0)
    if target and total > target + .05:
        save_plan(project, plan)
        raise ValueError(f'真实语音与镜头需要 {total:.2f} 秒，超出目标 {target:.2f} 秒；请缩短文案或放宽时长，不会截断语音。')
    if target:
        extra = (target - total) / len(plan['shots'])
        for shot in plan['shots']:
            shot['effective_duration'] += extra
    save_plan(project, plan)
    return {'status': 'voice_ready', 'duration': sum(s['effective_duration'] for s in plan['shots']), 'source': 'microsoft-edge-tts' if plan.get('voice_enabled', True) and not plan.get('audio') else 'imported-or-disabled'}


def render_project(args, preview=False):
    from media import assemble, concat_scenes, write_srt, run_ffmpeg
    from render import render_clip, SandTimeline
    project = project_path(args.project)
    plan = load_plan(project)
    check_approved(plan, project)
    if not preview and plan.get('voice_enabled', True) and not plan.get('audio'):
        if any(s.get('narration') and not s.get('voice') for s in plan['shots']):
            raise ValueError('旁白尚未生成，请先执行 voice；或明确关闭 voice_enabled。')
    resolved = copy.deepcopy(plan)
    for shot in resolved['shots']:
        shot['duration'] = shot.get('effective_duration', shot['duration'])
        if not plan.get('voice_enabled', True):
            shot.pop('voice', None)
    output = project / 'outputs'
    output.mkdir(exist_ok=True)
    width, height = plan['width'], plan['height']
    if preview:
        ratio = min(1, 640 / max(width, height))
        width, height = round(width * ratio / 2) * 2, round(height * ratio / 2) * 2
        resolved['shots'] = resolved['shots'][:2]
    for shot in resolved['shots']:
        seconds = min(5., shot['duration']) if preview else shot['duration']
        shot['duration'] = round(seconds * plan['fps']) / plan['fps']
    timeline = None
    neighbors = []
    if plan['style'] == 'sand' and plan.get('sand_transition', 'overlap') == 'overlap':
        scene_images = [input_path(project, shot['image']) for shot in resolved['shots']]
        timeline = SandTimeline(scene_images, [s['duration'] for s in resolved['shots']], width, height, float(plan.get('transition_seconds', 1.6)))
        neighbors = [(sha_file(image), shot['duration']) for image, shot in zip(scene_images, resolved['shots'])]
    clips = []
    for index, shot in enumerate(resolved['shots']):
        seconds = shot['duration']
        signature = hashlib.sha256(json.dumps([sha_file(input_path(project, shot['image'])), plan['style'], width, height, plan['fps'], seconds, args.no_hands,
                                               sha_file(SKILL_ROOT / 'scripts/render.py'), read_json(SKILL_ROOT / 'version.json')['version'],
                                               plan.get('sand_transition', 'overlap'), plan.get('transition_seconds', 1.6),
                                               neighbors[max(0, index - 1):index + 2]], sort_keys=True).encode()).hexdigest()[:14]
        clip = project / 'clips' / f"{shot['id']}-{signature}.mp4"
        if not clip.exists():
            render_clip(input_path(project, shot['image']), clip, plan['style'], seconds, width, height, plan['fps'], index, not args.no_hands,
                        timeline=timeline, scene_index=index)
        clips.append(clip)
        print(json.dumps({'shot': shot['id'], 'clip': str(clip), 'status': 'ready'}, ensure_ascii=False), flush=True)
    silent = output / ('preview.mp4' if preview else 'silent.mp4')
    concat_scenes(clips, silent)
    if preview:
        return {'status': 'preview_ready', 'file': str(silent), 'note': '无声动作试片；每镜头最多 5 秒，正式成片按真实语音时长。'}
    write_srt(resolved, output / 'subtitles.srt')
    final = output / 'creative-video.mp4'
    assemble(resolved, project, silent, final, not args.no_subtitles)
    run_ffmpeg(['-ss', str(max(.1, resolved['shots'][0]['duration'] * .8)), '-i', str(final), '-frames:v', '1', str(output / 'cover.jpg')])
    write_json(output / 'delivery.json', {'version': read_json(SKILL_ROOT / 'version.json')['version'], 'style': plan['style'],
               'duration': sum(s['duration'] for s in resolved['shots']), 'video': final.name, 'subtitles': 'subtitles.srt',
               'sand_transition': plan.get('sand_transition', 'overlap') if plan['style'] == 'sand' else None,
               'clips': [str(c.relative_to(project)).replace('\\', '/') for c in clips], 'approved_hash': plan['approved_hash']})
    return {'status': 'completed', 'video': str(final), 'subtitles': str(output / 'subtitles.srt')}


def doctor(args):
    from media import media_tool
    from shiyin_client import ShiyinClient
    report = {'skill': 'creative-video', 'version': read_json(SKILL_ROOT / 'version.json')['version'], 'speech': 'microsoft-edge-tts', 'styles': ['whiteboard', 'sand']}
    for tool in ['ffmpeg', 'ffprobe']:
        try:
            report[tool] = media_tool(tool)
        except RuntimeError as exc:
            report[tool] = {'available': False, 'message': str(exc)}
    try:
        client = ShiyinClient(args.shiyin_root, start_app=args.start_app)
        report['image_backend'] = {'connected': True, 'url': client.base, 'providers': client.catalog(), 'api_keys_exported': False}
    except RuntimeError as exc:
        report['image_backend'] = {'connected': False, 'message': str(exc)}
    return report


def main():
    parser = argparse.ArgumentParser(description='创意视频：白板/沙画、本机图片接口、微软配音与签名更新')
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('init'); p.add_argument('--plan', required=True); p.add_argument('--project', required=True)
    p = sub.add_parser('doctor'); p.add_argument('--shiyin-root', default=''); p.add_argument('--start-app', action='store_true')
    p = sub.add_parser('images'); p.add_argument('--project', required=True); p.add_argument('--shot'); p.add_argument('--shiyin-root', default=''); p.add_argument('--start-app', action='store_true')
    p.add_argument('--backend', choices=['shiyin', 'direct'], default='shiyin'); p.add_argument('--provider', default=''); p.add_argument('--model', default=''); p.add_argument('--api-base', default='')
    p.add_argument('--timeout', type=int, default=1800); p.add_argument('--regenerate', action='store_true'); p.add_argument('--retry-failed', action='store_true'); p.add_argument('--retry-unknown', action='store_true')
    for name in ['approve', 'voice', 'status', 'preview', 'render']:
        p = sub.add_parser(name); p.add_argument('--project', required=True)
        if name in ['preview', 'render']:
            p.add_argument('--no-hands', action='store_true'); p.add_argument('--no-subtitles', action='store_true')
    p = sub.add_parser('update'); p.add_argument('--apply', action='store_true'); p.add_argument('--check', action='store_true'); p.add_argument('--force', action='store_true')
    sub.add_parser('rollback')
    args = parser.parse_args()
    try:
        if args.command == 'update':
            from updater import apply_update, check_update
            result = apply_update() if args.apply else check_update(force=args.force)
        elif args.command == 'rollback':
            from updater import rollback
            result = rollback()
        else:
            from updater import check_update
            update = check_update()
            if update['status'] == 'available':
                print(json.dumps({'update_available': update['latest_version'], 'changes': update['changes'], 'action': '用户选择更新后执行 update --apply'}, ensure_ascii=False), flush=True)
            actions = {'init': initialize, 'doctor': doctor, 'images': generate_images, 'approve': approve, 'voice': generate_voice,
                       'status': lambda a: load_plan(project_path(a.project)), 'preview': lambda a: render_project(a, True), 'render': render_project}
            with operation_lock():
                result = actions[args.command](args)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except KeyboardInterrupt:
        print(json.dumps({'status': 'interrupted', 'message': '已停止后续步骤；已完成资产与已保存任务 ID 保留。'}, ensure_ascii=False))
        raise SystemExit(130)
    except Exception as exc:
        print(json.dumps({'status': 'error', 'message': str(exc)}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
