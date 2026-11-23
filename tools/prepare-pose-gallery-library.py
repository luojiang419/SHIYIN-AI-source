"""从用户拉取的上游源码准备仅本机个人使用的角色参考图库，不联网、不处理用户data。"""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def prepare(source: Path, target: Path):
    source = source.resolve()
    target = target.resolve()
    assert (source / "src/services/aiGenerator.ts").is_file(), "不是预期上游源码目录"
    assert (source / "LICENSE").is_file(), "缺少上游许可说明"
    target.mkdir(parents=True, exist_ok=True)
    records = []
    files = [*sorted((source / "img").rglob("*")), *sorted((source / "thumbs").rglob("*"))]
    files += [source / "data" / (kind + "-zh.json") for kind in ("portrait", "costume", "pose")]
    files += [source / "LICENSE"]
    for file in files:
        if not file.is_file():
            continue
        relative = file.relative_to(source)
        destination = target / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        # 只增补/替换明确的上游文件，不删除目标目录其他内容。
        if not destination.is_file() or destination.stat().st_size != file.stat().st_size:
            shutil.copy2(file, destination)
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        if hashlib.sha256(destination.read_bytes()).hexdigest() != digest:
            shutil.copy2(file, destination)
        records.append({"path": relative.as_posix(), "size": file.stat().st_size, "sha256": digest})
    report = {"source": "https://github.com/anhao/ai-pose-gallery-zh", "commit": "36ff730bea10788f4a991b410cb42bc36a776da2",
              "usage": "用户明确要求的本机个人非商业使用，图片权利归原作者", "files": records}
    (target / "manifest.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"target": str(target), "files": len(records), "bytes": sum(x["size"] for x in records)}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "本地资料/研究素材/ai-pose-gallery-zh")
    parser.add_argument("--target", type=Path, default=ROOT / "static/assets/pose-gallery/library")
    args = parser.parse_args()
    prepare(args.source, args.target)
