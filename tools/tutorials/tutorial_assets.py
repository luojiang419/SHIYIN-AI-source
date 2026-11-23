"""教程资源清单：只打包页面文件和明确关联的真实课程媒体。"""
import json
from pathlib import Path

BASE_FILES = ["index.html", "style.css", "glass.css", "motion.css", "app.js", "motion.js", "catalog.js", "videos.js", "使用说明.txt",
              "assets/logo.png", "assets/editorial.jpg"]


def tutorial_files(source: Path):
    text = (source / "videos.js").read_text(encoding="utf-8").strip()
    prefix = "window.TutorialVideos ="
    if not text.startswith(prefix) or not text.endswith(";"):
        raise ValueError("videos.js 应使用 window.TutorialVideos = JSON; 格式")
    config = json.loads(text[len(prefix):-1].strip())
    if config.get("schema") != 1 or not isinstance(config.get("items"), list):
        raise ValueError("视频课程清单格式错误")
    targets = list(BASE_FILES)
    ids = set()
    root = source.resolve()
    for course in config["items"]:
        if not isinstance(course, dict) or not course.get("id") or not course.get("lessonId") or not course.get("src"):
            raise ValueError("每个已收录视频必须填写 id、lessonId 和 src")
        if course["id"] in ids:
            raise ValueError("重复的视频 ID：" + course["id"])
        ids.add(course["id"])
        for field, suffixes in [("src", {".mp4", ".webm"}), ("poster", {".png", ".jpg", ".jpeg", ".webp"})]:
            name = course.get(field)
            if not name:
                continue
            if not isinstance(name, str) or not name.startswith("assets/") or "\\" in name or "?" in name or "#" in name or ".." in name.split("/"):
                raise ValueError("课程媒体须为 assets/ 下的相对路径：" + str(name))
            path = (source / name).resolve()
            if not path.is_relative_to(root) or path.suffix.lower() not in suffixes:
                raise ValueError("不支持的课程媒体路径或格式：" + name)
            if not path.is_file():
                raise FileNotFoundError("课程媒体尚未放入教程目录：" + name)
            if name not in targets:
                targets.append(name)
    for name in targets:
        if not (source / name).is_file():
            raise FileNotFoundError(name)
    return targets
