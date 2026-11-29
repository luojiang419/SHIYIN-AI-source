"""发布魔搭 Windows 全量安装基准或签名热更新。"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys
import urllib.request
import urllib.error
import re

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from modelscope.hub.api import HubApi

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from distribution.update_compatibility import assert_legacy_bridge
DATA = Path('D:/LW-Infinite-Canvas-Distribution')
REPOSITORY = 'jiangjiang419/lw-infinite-canvas-updates'


def sha256(path: Path) -> str:
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def file_url(path: str, repo: str = REPOSITORY) -> str:
    return f'https://modelscope.cn/api/v1/models/{repo}/repo?Revision=master&FilePath={path}'


def read_public(path: str, expected: Path, repo: str = REPOSITORY) -> None:
    # 大对象连接可能在Content-Length尚未读满时提前EOF；分段回读可恢复已验证的前缀，
    # 不能把截断误判为对象内容不同，更不能跳过最终整包摘要。
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    target = expected.with_suffix(expected.suffix + '.remote-check')
    size, position, stalled = expected.stat().st_size, 0, 0
    try:
        with target.open('wb') as handle:
            while position < size:
                end = min(size - 1, position + 8 * 1024 * 1024 - 1)
                request = urllib.request.Request(file_url(path, repo), headers={'Range': f'bytes={position}-{end}'})
                before = position
                with opener.open(request, timeout=120) as response:
                    match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', response.headers.get('Content-Range', ''))
                    if response.status != 206 or not match or tuple(map(int, match.groups())) != (position, end, size):
                        raise ValueError(f'ModelScope Range 回读响应不符：{path}')
                    while chunk := response.read(min(1024 * 1024, end - position + 1)):
                        handle.write(chunk)
                        position += len(chunk)
                        if position > end:
                            break
                stalled = stalled + 1 if position == before else 0
                if stalled >= 3:
                    raise ValueError(f'ModelScope 回读连续截断且无进展：{path}')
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


def public_bytes(path, repo):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(file_url(path, repo), timeout=45) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
        return None


def publish_full(installer, notes_file, repo, key, api):
    installer = installer.resolve(strict=True)
    match = re.fullmatch(r'LW-Infinite-Canvas-Setup-(\d+\.\d+\.\d+)\.exe', installer.name)
    if not match:
        raise ValueError('全量安装器文件名不符合发布约定')
    version = match[1]
    digest = sha256(installer)
    size = installer.stat().st_size
    checksum = f'{digest}  {installer.name}\n'.encode()
    if Path(str(installer) + '.sha256').read_bytes() != checksum or size < 5 * 1024 * 1024:
        raise ValueError('先验证正式安装器及校验文件')
    notes = notes_file.read_text(encoding='utf-8-sig').split('## 历史版本记录', 1)[0].strip()
    manifest = {'protocol_version': 1, 'version': version, 'size': size, 'sha256': digest, 'notes': notes}
    payload = json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))
    public_key = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
    body = json.dumps({'payload': payload, 'signature': key.sign(payload.encode()).hex(),
                       'public_key': public_key}, separators=(',', ':')).encode()
    if len(body) > 64 * 1024:
        raise ValueError('魔搭全量清单超过客户端读取上限')

    index = 'public/full.json'
    previous = public_bytes(index, repo)
    if previous is not None:
        old = json.loads(previous)
        if old['public_key'] != public_key:
            raise ValueError('现有全量索引公钥不一致')
        key.public_key().verify(bytes.fromhex(old['signature']), old['payload'].encode())
        old_manifest = json.loads(old['payload'])
        old_version = tuple(map(int, old_manifest['version'].split('.')))
        current_version = tuple(map(int, version.split('.')))
        if old_version > current_version or (old_version == current_version
                and (old_manifest['sha256'], old_manifest['size']) != (digest, size)):
            raise ValueError('禁止回退公网基线或替换同版本的正式安装器')

    path = f'installers/{version}/{installer.name}'
    checksum_path = f'installers/{version}/SHA256SUMS.txt'
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        request = urllib.request.Request(file_url(path, repo), headers={'Range': 'bytes=0-31'})
        with opener.open(request, timeout=45) as response:
            if response.status != 206 or response.headers.get('Content-Range') != f'bytes 0-31/{size}':
                raise ValueError('远端已存在不匹配的全量安装器')
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
        api.upload_file(path_or_fileobj=str(installer), path_in_repo=path, repo_id=repo,
                        commit_message=f'publish full installer {version}', disable_tqdm=True)
    read_public(path, installer, repo)
    if public_bytes(checksum_path, repo) != checksum:
        api.upload_file(path_or_fileobj=checksum, path_in_repo=checksum_path, repo_id=repo,
                        commit_message=f'publish installer checksum {version}', disable_tqdm=True)
    if public_bytes(checksum_path, repo) != checksum or public_bytes(index, repo) != previous:
        raise ValueError('全量校验文件回读失败或活动索引已被其他发布改动')
    if previous != body:
        api.upload_file(path_or_fileobj=body, path_in_repo=index, repo_id=repo,
                        commit_message=f'activate signed full baseline {version}', disable_tqdm=True)
    if public_bytes(index, repo) != body:
        raise ValueError('魔搭全量索引回读失败')
    print(json.dumps({'version': version, 'size': size, 'sha256': digest,
                      'installer': file_url(path, repo), 'index': file_url(index, repo)}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('snapshot', nargs='?', type=Path, help='包含 manifest.json 和 .lwcanvas-update 的构建目录')
    parser.add_argument('--full-installer', type=Path, help='包含相邻 .sha256 文件的正式安装器')
    parser.add_argument('--notes-file', type=Path, default=ROOT / 'release-notes/current.md')
    parser.add_argument('--repo', default=REPOSITORY)
    args = parser.parse_args()
    if bool(args.snapshot) == bool(args.full_installer):
        parser.error('选择热更新快照或 --full-installer 二者之一')
    key = Ed25519PrivateKey.from_private_bytes((DATA / 'signing-key').read_bytes())
    public_key = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
    if public_key != (ROOT / 'src-tauri/distribution-public-key.hex').read_text().strip():
        raise ValueError('发布密钥与 Windows 客户端内置公钥不一致')
    api = HubApi()
    if args.full_installer:
        publish_full(args.full_installer, args.notes_file, args.repo, key, api)
        return
    snapshot = args.snapshot.resolve(strict=True)
    manifest = json.loads((snapshot / 'manifest.json').read_text('utf-8-sig'))
    version = str(manifest['version'])
    package = snapshot / manifest['package']['name']
    if not package.is_file() or sha256(package) != manifest['package']['sha256']:
        raise ValueError('本地增量包缺失或哈希不符')
    previous = None
    try:
        assert_legacy_bridge(manifest)
    except ValueError:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                file_url('public/catalog.json', args.repo), timeout=30) as response:
            previous = json.load(response)
    catalog = public_catalog(manifest, key, previous)
    envelope = json.dumps(signed_envelope(manifest, key, version), separators=(',', ':')).encode()
    release_path = f'releases/{version}/{package.name}'
    api.upload_file(path_or_fileobj=str(package), path_in_repo=release_path, repo_id=args.repo,
                    commit_message=f'publish hot update {version}', disable_tqdm=False)
    read_public(release_path, package, args.repo)
    api.upload_file(path_or_fileobj=envelope, path_in_repo='public/latest.json', repo_id=args.repo,
                    commit_message=f'activate hot update {version}', disable_tqdm=True)
    catalog_bytes = json.dumps(catalog, separators=(',', ':')).encode()
    api.upload_file(path_or_fileobj=catalog_bytes,
                    path_in_repo='public/catalog.json', repo_id=args.repo,
                    commit_message=f'keep legacy upgrade route to {version}', disable_tqdm=True)
    if (public_bytes('public/latest.json', args.repo) != envelope
            or public_bytes('public/catalog.json', args.repo) != catalog_bytes):
        raise ValueError('魔搭热更新活动索引回读失败')
    print(json.dumps({'repo': args.repo, 'version': version, 'package': release_path,
                      'sha256': manifest['package']['sha256'], 'catalog': file_url('public/catalog.json')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
