"""Publish a signed hot-update snapshot to the public ModelScope update repository."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys
import urllib.request

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from modelscope.hub.api import HubApi

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from distribution.update_compatibility import assert_legacy_bridge
DATA = Path('D:/SHIYIN-Distribution')
REPOSITORY = 'jiangjiang419/shiyingai-updates'


def sha256(path: Path) -> str:
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def file_url(path: str, repo: str = REPOSITORY) -> str:
    return f'https://modelscope.cn/api/v1/models/{repo}/repo?Revision=master&FilePath={path}'


def read_public(path: str, expected: Path, repo: str = REPOSITORY) -> None:
    request = urllib.request.Request(file_url(path, repo), headers={'Range': 'bytes=0-'})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=120) as response:
        target = expected.with_suffix(expected.suffix + '.remote-check')
        with target.open('wb') as handle:
            while chunk := response.read(1024 * 1024):
                handle.write(chunk)
    try:
        if target.stat().st_size != expected.stat().st_size or sha256(target) != sha256(expected):
            raise ValueError(f'ModelScope 匿名回读校验失败：{path}')
    finally:
        target.unlink(missing_ok=True)


def public_catalog(manifest, key, previous=None):
    """固定旧客户端入口只能发布完整兼容检查点，未来纯前端更新保留该入口。"""
    try:
        assert_legacy_bridge(manifest)
        bridge = manifest
    except ValueError:
        if previous is None:
            raise ValueError('缺少旧版兼容检查点，请先构建并发布 --legacy-bridge 完整热更新')
        public_key = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
        if previous.get('public_key') != public_key:
            raise ValueError('已有兼容入口的公钥不匹配')
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(public_key)).verify(
            bytes.fromhex(previous['signature']), previous['payload'].encode())
        bridge = json.loads(previous['payload'])
        assert_legacy_bridge(bridge)
    if bridge['version'] > manifest['version']:
        raise ValueError('不能将兼容入口的最终目标回退到旧版本')
    return signed_envelope(bridge, key, manifest['version'])


def signed_envelope(manifest, key, target):
    payload = json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))
    plan = json.dumps({'protocol_version': 1, 'target_version': target}, separators=(',', ':'))
    return {'payload': payload, 'signature': key.sign(payload.encode()).hex(),
            'public_key': key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex(),
            'plan_payload': plan, 'plan_signature': key.sign(plan.encode()).hex()}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('snapshot', type=Path, help='包含 manifest.json 和 .shiyin-update 的构建目录')
    parser.add_argument('--repo', default=REPOSITORY)
    args = parser.parse_args()
    snapshot = args.snapshot.resolve(strict=True)
    manifest = json.loads((snapshot / 'manifest.json').read_text('utf-8-sig'))
    version = str(manifest['version'])
    package = snapshot / manifest['package']['name']
    if not package.is_file() or sha256(package) != manifest['package']['sha256']:
        raise ValueError('本地增量包缺失或哈希不符')
    key = Ed25519PrivateKey.from_private_bytes((DATA / 'signing-key').read_bytes())
    previous = None
    try:
        assert_legacy_bridge(manifest)
    except ValueError:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                file_url('public/catalog.json', args.repo), timeout=30) as response:
            previous = json.load(response)
    catalog = public_catalog(manifest, key, previous)
    envelope = json.dumps(signed_envelope(manifest, key, version), separators=(',', ':')).encode()
    api = HubApi()
    release_path = f'releases/{version}/{package.name}'
    api.upload_file(path_or_fileobj=str(package), path_in_repo=release_path, repo_id=args.repo,
                    commit_message=f'publish hot update {version}', disable_tqdm=False)
    read_public(release_path, package, args.repo)
    api.upload_file(path_or_fileobj=envelope, path_in_repo='public/latest.json', repo_id=args.repo,
                    commit_message=f'activate hot update {version}', disable_tqdm=True)
    api.upload_file(path_or_fileobj=json.dumps(catalog, separators=(',', ':')).encode(),
                    path_in_repo='public/catalog.json', repo_id=args.repo,
                    commit_message=f'keep legacy upgrade route to {version}', disable_tqdm=True)
    print(json.dumps({'repo': args.repo, 'version': version, 'package': release_path,
                      'sha256': manifest['package']['sha256'], 'catalog': file_url('public/catalog.json')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
