"""零额外入口依赖：必要时在技能目录之外准备独立运行环境。"""
from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import venv

ROOT = Path(__file__).resolve().parents[1]


def main():
    if sys.version_info < (3, 10):
        raise SystemExit('需要 Python 3.10 或以上。')
    modules = ['requests', 'psutil', 'edge_tts', 'PIL', 'numpy', 'cv2', 'scipy', 'cryptography']
    if not all(importlib.util.find_spec(name) for name in modules):
        from common import state_root
        env = state_root() / 'venv'
        python = env / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
        if not python.is_file():
            venv.EnvBuilder(with_pip=True).create(env)
        check = 'import requests,psutil,edge_tts,PIL,numpy,cv2,scipy,cryptography'
        if subprocess.run([str(python), '-c', check], capture_output=True).returncode:
            subprocess.run([str(python), '-m', 'pip', 'install', '-r', str(ROOT / 'requirements.txt')], check=True)
        raise SystemExit(subprocess.call([str(python), str(ROOT / 'scripts/creative_video.py'), *sys.argv[1:]]))
    from creative_video import main as cli
    cli()


if __name__ == '__main__':
    main()
