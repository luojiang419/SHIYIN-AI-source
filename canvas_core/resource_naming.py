"""下载与保存的统一命名：画布工程名 + 时间（无连字符）+ 可选序号 + 后缀。

规则与 static/js/resource-naming.js 保持一致，两端共用 tests/fixtures/resource-naming-cases.json。
"""
from __future__ import annotations

import datetime
import re
from typing import Iterable, Sequence

DEFAULT_TITLE = "未命名画布"
DEFAULT_WORK_PREFIX = "SHIYIN"
TITLE_MAX_CHARS = 80
FILENAME_MAX_CHARS = 220

_ILLEGAL = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
_EXTENSION_ALIASES = {"jpeg": "jpg", "jpe": "jpg", "tif": "tiff"}


def timestamp(value: datetime.datetime | Sequence[int] | None = None) -> str:
    """本地时间 yyyyMMddHHmmss。参数可以是 datetime 或 (年, 月, 日, 时, 分, 秒)。"""
    if value is None:
        value = datetime.datetime.now()
    elif not isinstance(value, datetime.datetime):
        parts = [int(item) for item in value]
        value = datetime.datetime(*parts)
    return value.strftime("%Y%m%d%H%M%S")


def clean_title(title: object, fallback: str = DEFAULT_TITLE) -> str:
    text = _ILLEGAL.sub("_", str(title or "")).strip().rstrip(". ")
    if len(text) > TITLE_MAX_CHARS:
        text = text[:TITLE_MAX_CHARS].rstrip(". ")
    if not text:
        text = fallback
    if text.upper() in _RESERVED:
        text += "_"
    return text


def clean_extension(ext: object) -> str:
    text = re.sub(r"[^0-9a-z]", "", str(ext or "").lower().lstrip("."))[:8]
    return _EXTENSION_ALIASES.get(text, text)


def sequence_suffix(index: int, total: int = 0) -> str:
    """一次操作中的第 1 个不加序号；第 2 个起 _02，总数超过 99 时用三位。"""
    index = int(index or 1)
    if index <= 1:
        return ""
    width = 3 if int(total or 0) > 99 or index > 99 else 2
    return f"_{index:0{width}d}"


def build(title: object, ext: object = "", date=None, index: int = 1, total: int = 0, fallback: str = DEFAULT_TITLE) -> str:
    stem = f"{clean_title(title, fallback)}{timestamp(date)}{sequence_suffix(index, total)}"
    suffix = clean_extension(ext)
    extension = f".{suffix}" if suffix else ""
    budget = FILENAME_MAX_CHARS - len(extension)
    if len(stem) > budget:
        stem = stem[:budget]
    return stem + extension


def batch(title: object, extensions: Iterable[object], date=None, fallback: str = DEFAULT_TITLE) -> list[str]:
    """同一次批量操作共用一个时间戳，第 2 个起追加序号。"""
    values = list(extensions)
    stamp = timestamp(date)
    return [build(title, ext, stamp_to_parts(stamp), index + 1, len(values), fallback) for index, ext in enumerate(values)]


def stamp_to_parts(stamp: str) -> tuple[int, int, int, int, int, int]:
    return (int(stamp[0:4]), int(stamp[4:6]), int(stamp[6:8]), int(stamp[8:10]), int(stamp[10:12]), int(stamp[12:14]))
