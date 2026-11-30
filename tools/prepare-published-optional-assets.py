"""从清单声明的现有魔搭仓库校验按需资源，并准备本地 worker 构建缓存。"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

import httpx


ROOT = Path(__file__).resolve().parents[1]
OVERLAY_ROOT = ROOT / "tools/video-depth-lab/worker-overlays"
MANIFESTS = (
    (ROOT / "canvas_core/optional_workers_manifest.json", "optional-assets", "optional_workers_manifest.json"),
    (ROOT / "canvas_core/tutorial_manifest.json", "tutorial-assets", "tutorial_manifest.json"),
)


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def manifest_entries(manifest: dict) -> dict[str, dict]:
    return manifest.get("workers") or manifest.get("files") or {}


def manifest_url(manifest: dict, prefix: str, filename: str) -> str:
    sample = next(iter(manifest_entries(manifest).values()))["url"]
    parsed = urlparse(sample)
    query = parse_qs(parsed.query, keep_blank_values=True)
    query["FilePath"] = [f"{prefix}/{manifest['version']}/{filename}"]
    return urlunparse(parsed._replace(query=urlencode(query, doseq=True)))


def verified_publication(path: Path, manifest: dict, manifest_sha256: str) -> bool:
    if not path.is_file():
        return False
    report = json.loads(path.read_text(encoding="utf-8"))
    if report.get("version") != manifest["version"] or report.get("verified") is not True:
        return False
    verified = {item.get("sha256") for item in report.get("files", []) if item.get("anonymous_verified") is True}
    expected = {manifest_sha256, *(entry["sha256"] for entry in manifest_entries(manifest).values())}
    return expected.issubset(verified)


def stream_verify(
    client: httpx.Client,
    entry: dict,
    target: Path | None = None,
    *,
    remote_size: int | None = None,
    remote_sha256: str | None = None,
) -> dict:
    expected_size = int(remote_size if remote_size is not None else entry["size"])
    expected_sha256 = str(remote_sha256 or entry["sha256"])
    digest = hashlib.sha256()
    size = 0
    temporary = target.with_name(target.name + ".download") if target else None
    if temporary:
        temporary.parent.mkdir(parents=True, exist_ok=True)
        temporary.unlink(missing_ok=True)
    with client.stream("GET", entry["url"], headers={"Accept-Encoding": "identity"}) as response:
        response.raise_for_status()
        output = temporary.open("wb") if temporary else None
        try:
            for chunk in response.iter_bytes(4 * 1024 * 1024):
                digest.update(chunk)
                size += len(chunk)
                if output:
                    output.write(chunk)
        finally:
            if output:
                output.close()
    if size != expected_size or digest.hexdigest() != expected_sha256:
        if temporary:
            temporary.unlink(missing_ok=True)
        raise ValueError(f"魔搭资源摘要不一致：{entry.get('path') or entry['url']}")
    if temporary:
        os.replace(temporary, target)
    return {**entry, "remote_size": size, "remote_sha256": digest.hexdigest(), "anonymous_verified": True}


def prepare_video_overlays(client: httpx.Client, manifest: dict) -> None:
    OVERLAY_ROOT.mkdir(parents=True, exist_ok=True)
    overlays = {}
    for name, entry in manifest["workers"].items():
        if not name.startswith("video-"):
            continue
        flavor = name.removeprefix("video-")
        target = OVERLAY_ROOT / f"{flavor}.exe"
        if not target.is_file() or target.stat().st_size != entry["size"] or sha256_file(target) != entry["sha256"]:
            print(f"download worker overlay: {name} ({entry['size']} bytes)", flush=True)
            stream_verify(client, entry, target)
        overlays[flavor] = {
            "file": target.name,
            "sha256": entry["sha256"],
            "source_sha256": entry["source_sha256"],
        }
    (OVERLAY_ROOT / "manifest.json").write_text(json.dumps(overlays, indent=2) + "\n", encoding="utf-8")


def verify_manifest(client: httpx.Client, path: Path, prefix: str, filename: str, force: bool) -> None:
    raw = path.read_bytes()
    manifest = json.loads(raw)
    version = manifest["version"]
    output = ROOT / "dist/optional-assets" / version
    publication = output / "publication.json"
    output.mkdir(parents=True, exist_ok=True)
    manifest_entry = {
        "size": len(raw),
        "sha256": sha256_bytes(raw),
        "url": manifest_url(manifest, prefix, filename),
        "path": f"{prefix}/{version}/{filename}",
    }
    if force or not verified_publication(publication, manifest, manifest_entry["sha256"]):
        print(f"verify published manifest: {filename}", flush=True)
        normalized = raw.replace(b"\r\n", b"\n")
        reports = [stream_verify(
            client,
            manifest_entry,
            remote_size=len(normalized),
            remote_sha256=sha256_bytes(normalized),
        )]
        for name, entry in manifest_entries(manifest).items():
            print(f"verify published asset: {name} ({entry['size']} bytes)", flush=True)
            target = None
            if filename == "optional_workers_manifest.json" and name.startswith("video-"):
                target = OVERLAY_ROOT / f"{name.removeprefix('video-')}.exe"
            reports.append(stream_verify(client, entry, target))
        publication.write_text(
            json.dumps({"version": version, "verified": True, "files": reports}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    else:
        print(f"reuse verified publication: {filename} {version}", flush=True)
    if filename == "optional_workers_manifest.json":
        prepare_video_overlays(client, manifest)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="忽略本地匿名回读凭证，重新校验全部远端资源")
    args = parser.parse_args()
    with httpx.Client(timeout=httpx.Timeout(180, connect=20), follow_redirects=True, trust_env=False) as client:
        for path, prefix, filename in MANIFESTS:
            verify_manifest(client, path, prefix, filename, args.force)


if __name__ == "__main__":
    main()
