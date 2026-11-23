"""解压后运行 python install.py；安装代码，依赖在首次使用时准备。"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import sys
import tempfile


def main():
    parser = argparse.ArgumentParser(description='安装创意视频 Codex 技能')
    parser.add_argument('--destination', type=Path)
    args = parser.parse_args()
    source = Path(__file__).resolve().parent
    destination = (args.destination or Path(os.getenv('CODEX_HOME') or Path.home() / '.codex') / 'skills/creative-video').expanduser().resolve()
    if source == destination:
        print('技能已位于安装目录。')
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        raise SystemExit('目标技能已存在。请通过现有技能的 update --apply 更新，或明确选择新的安装目录；不会覆盖。')
    with tempfile.TemporaryDirectory(prefix='.creative-video-install-', dir=destination.parent) as work:
        stage = Path(work) / 'stage'
        shutil.copytree(source, stage, ignore=shutil.ignore_patterns('__pycache__', '*.pyc', '.git'))
        stage.rename(destination)
    print(f'已安装：{destination}\n请新建 Codex 聊天并使用 $creative-video。首次使用会准备运行依赖。')


if __name__ == '__main__':
    main()
