"""技能运行目录、原子写入及跨命令互斥；不保存服务密钥。"""
from __future__ import annotations

import contextlib
import json
import os
from pathlib import Path
import time

SKILL_ROOT = Path(__file__).resolve().parents[1]


def state_root() -> Path:
    override = os.getenv('CREATIVE_VIDEO_STATE_DIR')
    base = Path(override).expanduser() if override else Path(os.getenv('LOCALAPPDATA') or Path.home() / '.local/share') / 'SHIYIN-Creative-Video'
    base.mkdir(parents=True, exist_ok=True)
    return base


def read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding='utf-8-sig'))
    except FileNotFoundError:
        return default


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + f'.{os.getpid()}.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temp, path)


@contextlib.contextmanager
def operation_lock(root: Path = SKILL_ROOT):
    import hashlib
    key = hashlib.sha256(str(root.resolve()).casefold().encode()).hexdigest()[:16]
    path = state_root() / f'operation-{key}.lock'
    for attempt in range(2):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            break
        except FileExistsError:
            saved = read_json(path, {})
            try:
                import psutil
                alive = psutil.pid_exists(int(saved.get('pid', -1)))
            except (ImportError, ValueError):
                alive = True
            if alive or attempt:
                raise RuntimeError('此技能正在执行其他任务；请待任务结束后更新或重试。') from None
            path.unlink(missing_ok=True)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            json.dump({'pid': os.getpid(), 'created': time.time()}, handle)
        yield
    finally:
        path.unlink(missing_ok=True)


def require_external_output(path: Path) -> Path:
    path = path.expanduser().resolve()
    if path == SKILL_ROOT or SKILL_ROOT in path.parents:
        raise ValueError('作品目录必须位于技能包之外，避免更新覆盖作品。')
    return path
