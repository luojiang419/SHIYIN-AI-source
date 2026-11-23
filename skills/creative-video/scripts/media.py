"""微软在线配音、真实音频时长和最终媒体合成。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import time

from common import write_json


def media_tool(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    root = os.getenv('SHIYIN_AI_HOME', '')
    if root:
        for candidate in [Path(root) / 'app/runtime/bin' / (name + '.exe'), Path(root) / 'app/backend' / (name + '.exe')]:
            if candidate.is_file():
                return str(candidate)
    raise RuntimeError(f'未找到 {name}；请将 FFmpeg/FFprobe 加入 PATH。')


def duration(path: Path) -> float:
    result = subprocess.run([media_tool('ffprobe'), '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', str(path)],
                            capture_output=True, check=True, text=True)
    return float(json.loads(result.stdout)['format']['duration'])


def run_ffmpeg(args: list[str]) -> None:
    result = subprocess.run([media_tool('ffmpeg'), '-y', '-v', 'error', *args], capture_output=True)
    if result.returncode:
        raise RuntimeError('FFmpeg 执行失败：' + result.stderr.decode('utf-8', errors='replace')[-1800:])


async def speak(text: str, voice: str, rate: str, target: Path, attempts: int = 3):
    import edge_tts
    target.parent.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(json.dumps([text, voice, rate], ensure_ascii=False).encode()).hexdigest()
    metadata = target.with_suffix('.voice.json')
    if target.exists() and metadata.exists():
        saved = json.loads(metadata.read_text(encoding='utf-8'))
        if saved.get('hash') == key and duration(target) > 0:
            return saved
    for attempt in range(attempts):
        temp = target.with_name(target.name + '.part')
        events = []
        try:
            communicator = edge_tts.Communicate(text, voice, rate=rate, boundary='SentenceBoundary')
            with temp.open('wb') as handle:
                async for chunk in communicator.stream():
                    if chunk['type'] == 'audio':
                        handle.write(chunk['data'])
                    elif chunk['type'] in {'SentenceBoundary', 'WordBoundary'}:
                        events.append({'text': chunk['text'], 'start_ms': chunk['offset'] / 10000,
                                       'duration_ms': chunk['duration'] / 10000})
            if not temp.stat().st_size:
                raise RuntimeError('微软配音没有返回音频。')
            os.replace(temp, target)
            record = {'hash': key, 'voice': voice, 'rate': rate, 'duration': duration(target), 'boundaries': events}
            write_json(metadata, record)
            return record
        except Exception as exc:
            temp.unlink(missing_ok=True)
            if attempt == attempts - 1:
                raise RuntimeError('微软 Edge 配音失败，已保留其他结果；可能是网络、限流或接口变化。请稍后重试或导入旁白音频。') from exc
            await asyncio.sleep(min(12, 2 ** (attempt + 1)))


def srt_stamp(seconds: float) -> str:
    ms = max(0, round(seconds * 1000))
    return f'{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}'


def write_srt(plan: dict, target: Path):
    cues = []
    offset = 0.0
    for shot in plan['shots']:
        text = shot.get('narration', '').strip()
        if text:
            bounds = (shot.get('voice_metadata') or {}).get('boundaries') or []
            if bounds:
                for event in bounds:
                    start = offset + float(event['start_ms']) / 1000
                    end = min(offset + shot['duration'], start + max(.2, float(event['duration_ms']) / 1000))
                    if end > start:
                        cues.append((start, end, event['text']))
            else:
                cues.append((offset + .1, offset + min(shot.get('voice_duration', shot['duration'] - .25), shot['duration'] - .1), text))
        offset += shot['duration']
    target.write_text('\n\n'.join(f'{i}\n{srt_stamp(start)} --> {srt_stamp(end)}\n{text}' for i, (start, end, text) in enumerate(cues, 1)) + '\n', encoding='utf-8')


def concat_scenes(clips: list[Path], target: Path):
    listing = target.parent / 'concat.txt'
    listing.write_text('\n'.join("file '" + str(p.resolve()).replace('\\', '/').replace("'", "'\\''") + "'" for p in clips), encoding='utf-8')
    run_ffmpeg(['-f', 'concat', '-safe', '0', '-i', str(listing), '-c', 'copy', '-movflags', '+faststart', str(target)])


def assemble(plan: dict, project: Path, silent: Path, output: Path, subtitles: bool = True):
    inputs = ['-i', str(silent)]
    graph, labels, cursor, index = [], [], 0.0, 1
    audio_path = plan.get('audio')
    total = sum(s['duration'] for s in plan['shots'])
    if audio_path:
        inputs += ['-i', str(project / audio_path)]
        graph.append(f'[1:a]aresample=48000,apad,atrim=0:{total}[voice]')
        labels.append('[voice]')
        index = 2
    else:
        for shot in plan['shots']:
            if shot.get('voice'):
                inputs += ['-i', str(project / shot['voice'])]
                label = f'v{index}'
                graph.append(f'[{index}:a]aresample=48000,adelay={round(cursor * 1000)}:all=1[{label}]')
                labels.append(f'[{label}]')
                index += 1
            cursor += shot['duration']
    voice_count = len(labels)
    if voice_count:
        graph.append(''.join(labels) + f'amix=inputs={voice_count}:normalize=0,apad,atrim=0:{total}[narration]')
    if plan.get('music'):
        inputs += ['-stream_loop', '-1', '-i', str(project / plan['music'])]
        volume = float(plan.get('music_volume', .12))
        graph.append(f'[{index}:a]aresample=48000,volume={volume},atrim=0:{total},afade=t=out:st={max(0,total-1.5)}:d=1.5[bgm]')
        if voice_count:
            graph.append('[narration][bgm]amix=inputs=2:normalize=0,alimiter=limit=0.95[aout]')
        else:
            graph.append('[bgm]alimiter=limit=0.95[aout]')
    elif voice_count:
        graph.append('[narration]alimiter=limit=0.95[aout]')
    has_audio = bool(voice_count or plan.get('music'))
    srt = project / 'outputs/subtitles.srt'
    # cwd 使用项目目录，避免 Windows 盘符在字幕滤镜中转义。
    if subtitles and srt.exists() and srt.stat().st_size > 1:
        graph.append("[0:v]subtitles=outputs/subtitles.srt:force_style='Fontsize=20,MarginV=24,Outline=1'[vout]")
    args = inputs
    if graph:
        args += ['-filter_complex', ';'.join(graph)]
    burn = any('[vout]' in f for f in graph)
    args += ['-map', '[vout]' if burn else '0:v', '-c:v', 'libx264' if burn else 'copy']
    if has_audio:
        args += ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k']
    args += ['-t', str(total), '-movflags', '+faststart', str(output.resolve())]
    result = subprocess.run([media_tool('ffmpeg'), '-y', '-v', 'error', *args], cwd=project, capture_output=True)
    if result.returncode:
        raise RuntimeError('最终合成失败，片段已保留：' + result.stderr.decode('utf-8', errors='replace')[-1800:])
    run_ffmpeg(['-i', str(output), '-f', 'null', '-'])
