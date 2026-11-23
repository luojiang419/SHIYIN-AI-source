"""导入作者录像：生成网页 MP4、真实帧封面与课程清单；保留源文件。"""
import argparse
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
COURSES = [
    ("一键复刻.mov", "poseReplicate", "一键复刻"),
    ("批量换装.mp4", "batchGenerator", "批量换装"),
    ("LOOKBOOK.mov", "lookbook", "Lookbook 平面广告"),
    ("创建多视图.mp4", "multiView", "创建多视图"),
    ("全能模式.mov", "universal", "全能模式"),
    ("视频生成.mov", "video", "视频生成"),
    ("重构画面.mp4", "atlas-edit", "重构画面 · 局部编辑"),
    ("拼图.mp4", "storyboardMerge", "拼图与排版"),
    ("结果对比.mp4", "resultCompare", "结果对比"),
]


def run(*args):
    subprocess.run(args, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--resume", action="store_true", help="复用比源文件更新且已完成的 MP4，继续中断的导入")
    args = parser.parse_args()
    source = args.source.resolve()
    for filename, _, _ in COURSES:
        if not (source / filename).is_file():
            raise FileNotFoundError(source / filename)
    tutorial = ROOT / "static/tutorial"
    items = []
    for filename, lesson, title in COURSES:
        video = tutorial / f"assets/videos/{lesson}.mp4"
        poster = tutorial / f"assets/posters/{lesson}.jpg"
        video.parent.mkdir(parents=True, exist_ok=True)
        poster.parent.mkdir(parents=True, exist_ok=True)
        # MOV 录屏码率很高，转为高质量 1080p H.264/AAC；已有 MP4 无损重封装。
        codec = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", "6",
                 "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"] if filename.endswith(".mov") else ["-c", "copy"]
        pending = video.with_suffix(".pending.mp4")
        if not (args.resume and video.is_file() and video.stat().st_mtime >= (source / filename).stat().st_mtime):
            run("ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source / filename),
                "-map", "0:v:0", "-map", "0:a:0?", *codec, "-movflags", "+faststart", str(pending))
            pending.replace(video)
        run("ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-ss", "3", "-i", str(video),
            "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "3", str(poster))
        probe = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                           "format=duration", "-of", "json", str(video)]))
        items.append({"id": f"{lesson}-recording-01", "lessonId": lesson, "title": title,
                      "src": video.relative_to(tutorial).as_posix(),
                      "poster": poster.relative_to(tutorial).as_posix(),
                      "durationSeconds": round(float(probe["format"]["duration"]), 3)})
        print(f"已导入 {title}：{video.stat().st_size:,} bytes", flush=True)
    # 所有文件成功后再切换清单，避免中途失败发布不完整课程。
    (tutorial / "videos.js").write_text("window.TutorialVideos = " + json.dumps(
        {"schema": 1, "items": items}, ensure_ascii=False, indent=2) + ";\n", encoding="utf-8")


if __name__ == "__main__":
    main()
