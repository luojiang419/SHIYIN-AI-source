"""每天首次使用检查签名版本清单；显式更新、事务替换与回退。"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tempfile
import time
from urllib.parse import urlparse
import uuid
import zipfile

import requests
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from common import SKILL_ROOT, operation_lock, read_json, state_root, write_json


def semver(value: str) -> tuple[int, int, int]:
    if not re.fullmatch(r'\d+\.\d+\.\d+', value):
        raise ValueError('技能版本必须为稳定 SemVer，例如 1.2.0。')
    return tuple(map(int, value.split('.')))


def canonical(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()


def verify_manifest(data: dict, public_key: str) -> dict:
    payload = data['payload']
    Ed25519PublicKey.from_public_bytes(bytes.fromhex(public_key)).verify(base64.b64decode(data['signature'], validate=True), canonical(payload))
    if payload['skill'] != 'creative-video':
        raise ValueError('更新清单技能名称不匹配。')
    semver(payload['version'])
    if not re.fullmatch('[a-f0-9]{64}', payload['sha256']):
        raise ValueError('更新校验值无效。')
    if int(payload['size']) <= 0 or int(payload['size']) > 200 * 1024 * 1024:
        raise ValueError('更新包大小超出限制。')
    parsed = urlparse(payload['download_url'])
    if parsed.scheme != 'https' or parsed.hostname not in {'modelscope.cn', 'www.modelscope.cn'}:
        raise ValueError('更新来源不是允许的魔搭 HTTPS 地址。')
    if not parsed.path.startswith('/api/v1/models/jiangjiang419/creative-video-skill/repo'):
        raise ValueError('更新包不属于此技能仓库。')
    return payload


def check_update(force: bool = False, root: Path = SKILL_ROOT) -> dict:
    local = read_json(root / 'version.json')
    cache_path = state_root() / 'update-check.json'
    cached = read_json(cache_path, {})
    if not force and time.time() - cached.get('checked_at', 0) < 86400 and cached.get('local_version') == local['version']:
        return cached['result']
    try:
        response = requests.get(local['manifest_url'], timeout=(3, 5))
        response.raise_for_status()
        if len(response.content) > 128 * 1024:
            raise ValueError('版本清单过大。')
        payload = verify_manifest(response.json(), local['update_public_key'])
        available = semver(payload['version']) > semver(local['version'])
        result = {'status': 'available' if available else 'up_to_date', 'local_version': local['version'],
                  'latest_version': payload['version'], 'changes': payload.get('changes', []), 'manifest': payload}
    except Exception:
        result = {'status': 'unavailable', 'local_version': local['version'], 'message': '本次无法验证更新；继续使用当前技能，不影响视频制作。'}
    write_json(cache_path, {'checked_at': time.time(), 'local_version': local['version'], 'result': result})
    return result


def extract_verified(archive: Path, destination: Path, expected_version: str, public_key: str):
    with zipfile.ZipFile(archive) as z:
        infos = z.infolist()
        if len(infos) > 3000 or sum(i.file_size for i in infos) > 200 * 1024 * 1024:
            raise ValueError('更新包解压后超出限制。')
        seen = set()
        for item in infos:
            raw = item.filename
            path = PurePosixPath(raw)
            if '\\' in raw or ':' in raw or path.is_absolute() or '..' in path.parts or not path.parts or path.parts[0] != 'creative-video':
                raise ValueError('更新包包含不安全路径。')
            if stat.S_ISLNK(item.external_attr >> 16):
                raise ValueError('更新包不允许符号链接。')
            relative = Path(*path.parts[1:])
            if not relative.parts:
                continue
            key = str(relative).casefold()
            if key in seen:
                raise ValueError('更新包包含重复路径。')
            seen.add(key)
            target = destination / relative
            if item.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(item) as source, target.open('wb') as output:
                    shutil.copyfileobj(source, output)
    metadata = read_json(destination / 'version.json', {})
    if metadata.get('version') != expected_version or metadata.get('update_public_key') != public_key:
        raise ValueError('更新包版本或签名公钥不匹配。')
    skill = destination / 'SKILL.md'
    if not skill.is_file() or 'name: creative-video' not in skill.read_text(encoding='utf-8')[:500]:
        raise ValueError('更新包缺少正确的技能入口。')
    if not (destination / 'scripts/run.py').is_file():
        raise ValueError('更新包缺少运行入口。')


def replace_tree(stage: Path, root: Path) -> Path:
    old = root.with_name('.creative-video-previous-' + uuid.uuid4().hex)
    key = hashlib.sha256(str(root.resolve()).casefold().encode()).hexdigest()[:16]
    backup = state_root() / 'backups' / key / (time.strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:8])
    root.rename(old)
    try:
        stage.rename(root)
    except BaseException:
        old.rename(root)
        raise
    backup.parent.mkdir(parents=True, exist_ok=True)
    try:
        shutil.move(str(old), backup)
    except Exception:
        # 新版已安装；保留同盘原件，不能因备份迁移失败丢失回退入口。
        backup = old
    return backup


def apply_update(root: Path = SKILL_ROOT) -> dict:
    with operation_lock(root):
        result = check_update(force=True, root=root)
        if result['status'] != 'available':
            return result
        payload = result['manifest']
        required_python = tuple(map(int, payload.get('min_python', '3.10').split('.')))
        if sys.version_info[:len(required_python)] < required_python:
            raise ValueError('新版需要 Python ' + payload['min_python'] + ' 或以上；原技能保持不变。')
        local = read_json(root / 'version.json')
        with tempfile.TemporaryDirectory(prefix='.creative-video-update-', dir=root.parent) as work:
            work = Path(work)
            archive = work / 'release.zip'
            sha = hashlib.sha256()
            size = 0
            with requests.get(payload['download_url'], timeout=(10, 120), stream=True) as response:
                response.raise_for_status()
                with archive.open('wb') as handle:
                    for chunk in response.iter_content(1024 * 1024):
                        size += len(chunk)
                        if size > payload['size']:
                            raise ValueError('下载大小超过签名清单。')
                        sha.update(chunk)
                        handle.write(chunk)
            if size != payload['size'] or sha.hexdigest() != payload['sha256']:
                raise ValueError('更新包大小或 SHA-256 不符；原技能保持不变。')
            stage = work / 'stage'
            stage.mkdir()
            extract_verified(archive, stage, payload['version'], local['update_public_key'])
            backup = replace_tree(stage, root)
        return {'status': 'updated', 'version': payload['version'], 'backup': str(backup),
                'message': '技能已更新。正在运行的旧会话指令可能仍缓存，请在新聊天中使用新版。'}


def rollback(root: Path = SKILL_ROOT) -> dict:
    with operation_lock(root):
        key = hashlib.sha256(str(root.resolve()).casefold().encode()).hexdigest()[:16]
        candidates = sorted((state_root() / 'backups' / key).glob('*'), reverse=True)
        candidates = [p for p in candidates if (p / 'version.json').is_file()]
        if not candidates:
            raise ValueError('没有可回退的技能备份。')
        previous = candidates[0]
        with tempfile.TemporaryDirectory(prefix='.creative-video-rollback-', dir=root.parent) as work:
            stage = Path(work) / 'stage'
            shutil.copytree(previous, stage)
            backup = replace_tree(stage, root)
        return {'status': 'rolled_back', 'version': read_json(root / 'version.json')['version'], 'backup': str(backup)}
