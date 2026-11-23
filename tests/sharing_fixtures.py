"""共享功能测试用的内存宿主：不启动 FastAPI，也不依赖 main.py。"""
from __future__ import annotations

import copy
import os
import tempfile
import threading
import urllib.parse
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Optional

from canvas_core.account_storage import account_scope, current_account_id
from canvas_core.sharing_service import SharingHost, SharingService
from canvas_core.sharing_snapshot import SnapshotHost


class FakeAccounts:
    """每个账号一个目录 + 一组画布；/assets/<相对路径> 解析到账号目录，行为与 main.py 的账号相对 URL 一致。"""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.canvases: dict[str, dict[str, dict[str, Any]]] = {}
        self.events: list[tuple[str, str, int]] = []
        self.lock = threading.RLock()

    def directory(self, account_id: str) -> Path:
        path = self.root / "accounts" / account_id / "media"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, account_id: str, relative: str, data: bytes) -> str:
        target = self.directory(account_id) / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return "/assets/" + relative.replace(os.sep, "/")

    def put_canvas(self, account_id: str, canvas: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            store = self.canvases.setdefault(account_id, {})
            previous = store.get(canvas["id"])
            canvas = copy.deepcopy(canvas)
            canvas["revision"] = int((previous or {}).get("revision") or 0) + 1
            store[canvas["id"]] = canvas
            return copy.deepcopy(canvas)

    # ---- SharingHost 回调（在 account_scope 内调用） ----
    def resolve(self, url: str) -> Optional[str]:
        text = urllib.parse.unquote(str(url or "").split("?", 1)[0])
        if not text.startswith("/assets/"):
            return None
        path = self.directory(current_account_id()) / text[len("/assets/"):]
        return str(path) if path.exists() else None

    def collect(self, value: Any, found: Optional[list[str]] = None) -> list[str]:
        found = [] if found is None else found
        if isinstance(value, str):
            text = value.strip()
            if text and self.resolve(text) and text not in found:
                found.append(text)
        elif isinstance(value, dict):
            for child in value.values():
                self.collect(child, found)
        elif isinstance(value, list):
            for child in value:
                self.collect(child, found)
        return found

    def host(self) -> SharingHost:
        def record(canvas_id: str):
            item = self.canvases.get(current_account_id(), {}).get(canvas_id)
            return None if item is None else {"revision": item["revision"], "deleted_at": item.get("deleted_at", 0),
                                              "title": item.get("title", "")}

        def get(canvas_id: str):
            item = self.canvases.get(current_account_id(), {}).get(canvas_id)
            return copy.deepcopy(item) if item else None

        def snapshot_host():
            root = os.path.realpath(self.directory(current_account_id()))
            return SnapshotHost(self.collect, self.resolve, lambda path: os.path.realpath(path).startswith(root))

        def save(canvas: dict[str, Any]):
            return self.put_canvas(current_account_id(), canvas)

        return SharingHost(
            account_scope=account_scope, canvas_record=record, get_canvas=get, snapshot_host=snapshot_host,
            receive_dir=lambda: self.directory(current_account_id()) / "input" / "shared",
            url_for_path=lambda path: "/assets/" + os.path.relpath(path, self.directory(current_account_id())).replace(os.sep, "/"),
            save_canvas=save, resolve_project=lambda project: project or "default",
            canvas_titles=lambda project: {c["title"] for c in self.canvases.get(current_account_id(), {}).values()
                                           if (c.get("project") or "default") == (project or "default")},
            broadcast=lambda topic, entity, revision: self.events.append((topic, entity, revision)),
            allowed_roots=lambda: [str(self.directory(current_account_id()))],
        )


class SharingEnvironment:
    def __init__(self, **options: Any) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.root = Path(self._temp.name)
        self.accounts = FakeAccounts(self.root)
        options.setdefault("debounce", 0.05)
        options.setdefault("max_wait", 0.3)
        options.setdefault("retry_delays", (0.05, 0.1))
        self.service = SharingService(self.root / "sharing", self.accounts.host(), **options)

    def close(self) -> None:
        self.service.stop()
        self._temp.cleanup()

    def canvas_with_image(self, account_id: str, canvas_id: str = "c1", title: str = "夏季新品",
                          data: bytes = b"\x89PNG-fake-1") -> dict[str, Any]:
        url = self.accounts.write(account_id, f"output/{canvas_id}.png", data)
        return self.accounts.put_canvas(account_id, {
            "id": canvas_id, "title": title, "project": "p1", "pinned": True,
            "nodes": [{"id": "n1", "type": "image", "name": "主图", "url": url}],
            "connections": [], "viewport": {"x": 0, "y": 0, "scale": 1},
            "logs": [{"text": "不应共享"}],
        })
