"""构建独立技能更新包并发布至专用魔搭仓库；签名私钥始终在用户目录。"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import sys
import zipfile
from datetime import datetime, timedelta, timezone

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat, PublicFormat
import requests

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / 'skills/creative-video'
sys.path.insert(0, str(SKILL / 'scripts'))
from common import state_root, write_json
from updater import canonical, verify_manifest, semver

REPO = 'jiangjiang419/creative-video-skill'


def url(path):
    from urllib.parse import urlencode
    return f'https://modelscope.cn/api/v1/models/{REPO}/repo?' + urlencode({'Revision': 'master', 'FilePath': path})


def read_public(path, expected):
    with requests.get(url(path), headers={'Range': 'bytes=0-'}, timeout=(10, 120)) as response:
        response.raise_for_status()
        if hashlib.sha256(response.content).digest() != hashlib.sha256(expected).digest():
            raise ValueError('魔搭匿名回读校验不一致：' + path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--version', default='1.0.0')
    parser.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    semver(args.version)
    released_at = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
    key_path = state_root() / 'publisher/creative-video-ed25519.key'
    key_path.parent.mkdir(parents=True, exist_ok=True)
    if key_path.exists():
        key = Ed25519PrivateKey.from_private_bytes(key_path.read_bytes())
    else:
        key = Ed25519PrivateKey.generate()
        fd = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb') as handle:
            handle.write(key.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption()))
    public_key = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
    existing = json.loads((SKILL / 'version.json').read_text(encoding='utf-8')) if (SKILL / 'version.json').exists() else {}
    if existing.get('update_public_key') and existing['update_public_key'] != public_key:
        raise ValueError('发布私钥与已固定公钥不匹配，不允许无意更换用户信任根。')
    version = {'skill': 'creative-video', 'version': args.version, 'min_python': '3.10', 'repository': REPO,
               'manifest_url': url('latest.json'), 'update_public_key': public_key}
    write_json(SKILL / 'version.json', version)
    output = ROOT / '本地资料/产出/创作输出/creative-video-skill' / args.version
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f'creative-video-{args.version}.zip'
    files = []
    for path in SKILL.rglob('*'):
        if not path.is_file() or '__pycache__' in path.parts or path.suffix in {'.pyc', '.pyo'}:
            continue
        relative = path.relative_to(SKILL)
        if any(part.startswith('.') for part in relative.parts) or path.suffix in {'.key', '.env'}:
            raise ValueError('发布目录包含不应上传的隐藏文件或密钥。')
        if path.suffix in {'.py', '.md', '.json', '.yaml', '.yml', '.txt'}:
            path.read_bytes().decode('utf-8')
        files.append(path)
    with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for path in sorted(files):
            info = zipfile.ZipInfo('creative-video/' + path.relative_to(SKILL).as_posix(), date_time=(2026, 10, 26, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            z.writestr(info, path.read_bytes())
    content = archive.read_bytes()
    release_path = f'releases/{args.version}/{archive.name}'
    payload = {'schema_version': 1, 'skill': 'creative-video', 'version': args.version,
               'released_at': released_at, 'min_python': '3.10', 'size': len(content),
               'sha256': hashlib.sha256(content).hexdigest(), 'download_url': url(release_path),
               'changes': []}
    active = False
    for line in (SKILL / 'CHANGELOG.md').read_text(encoding='utf-8').splitlines():
        if line.startswith('## '):
            active = line.split()[1] == args.version
        elif active and line.startswith('- '):
            payload['changes'].append(line[2:])
    if not payload['changes']:
        raise ValueError('发布前需要在 CHANGELOG.md 填写本版本更新内容。')
    envelope = {'payload': payload, 'signature': base64.b64encode(key.sign(canonical(payload))).decode()}
    verify_manifest(envelope, public_key)
    write_json(output / 'latest.json', envelope)
    readme = f'''---
license: mit
---

# 创意视频 Codex 技能

将文本、SRT 和参考图片制作成白板手绘或数字沙画视频。语言模型只需负责文案与分镜，图片工具优先复用本机 SHIYIN AI 的模型和 Key，配音使用 Microsoft Edge 在线朗读。

当前版本：{args.version}。本仓库分发技能代码和必要手势图片，不含模型权重、VoxCPM2、用户账号、图片 API Key 或用户作品。

## 安装

1. 在文件列表下载 `releases/{args.version}/{archive.name}` 并解压。
2. 使用 Python 3.10+ 在解压的 `creative-video` 目录运行 `python install.py`。
3. 新建 Codex 聊天，输入 `$creative-video`。首次运行会在用户目录准备依赖；请确保 FFmpeg 和 FFprobe 已加入 PATH。
4. 安装并登录本机 SHIYIN AI，配置可用图片模型；未安装时也支持用户显式配置的兼容文生图接口。

示例：使用 $creative-video，把我的文本和参考图片做成 30 秒数字沙画，使用中文微软女声，先展示素材与动作试片。

## 更新

技能每天首次使用检查 `latest.json`。发现新版本会让助手提示，用户选择后执行 `python scripts/run.py update --apply`；回退用 `python scripts/run.py rollback`。使用 Ed25519 固定公钥验证清单与 SHA-256 验证安装包，更新前保留原件；作品和配置保存在技能目录之外。此机制是使用时提示，不是后台推送。

微软在线朗读可能限流或因网络/接口变化失败；技能串行生成、缓存与退避重试，不保证无限稳定使用。数字沙画为程序渲染，支持手势驱动积沙，默认旧画缓慢吹散同时下一幕渐入，无空台停顿；不是实拍或通用人物动画。

安装包 SHA-256：`{payload['sha256']}`。详细操作随包的 SKILL.md 和 references 提供。
'''
    (output / 'README.md').write_text(readme, encoding='utf-8')
    if args.publish:
        prior = requests.get(url('latest.json'), timeout=(10, 30))
        if prior.status_code != 404:
            prior.raise_for_status()
            previous = verify_manifest(prior.json(), public_key)
            if semver(args.version) <= semver(previous['version']):
                raise ValueError('该版本已发布或比当前版本更旧；请发布新的递增版本，不覆盖历史更新包。')
        from modelscope.hub.api import HubApi
        api = HubApi()
        api.upload_file(path_or_fileobj=str(archive), path_in_repo=release_path, repo_id=REPO,
                        commit_message=f'release creative-video {args.version}', disable_tqdm=True)
        read_public(release_path, content)
        api.upload_file(path_or_fileobj=readme.encode(), path_in_repo='README.md', repo_id=REPO,
                        commit_message=f'document skill {args.version}', disable_tqdm=True)
        manifest = (output / 'latest.json').read_bytes()
        api.upload_file(path_or_fileobj=manifest, path_in_repo='latest.json', repo_id=REPO,
                        commit_message=f'activate creative-video {args.version}', disable_tqdm=True)
        read_public('latest.json', manifest)
    print(json.dumps({'version': args.version, 'archive': str(archive), 'files': len(files), 'size': len(content),
                      'sha256': payload['sha256'], 'repository': f'https://www.modelscope.cn/models/{REPO}',
                      'published': args.publish}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
