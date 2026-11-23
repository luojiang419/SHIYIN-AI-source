from __future__ import annotations

import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from .person_depth_components import PersonDepthComponentManager, PersonDepthComponentUnavailable, sha256_file


PERSON_DEPTH_PROTOCOL_VERSION = 1
PERSON_DEPTH_WORKER_512_SHA256 = "2b75ee4c77e759ca0dc3467fabcca81c66696d444d3cefb7e9ea5d67683e70da"
# worker 每次推理后把模型留在内存，空闲 300 秒后卸载；提前一点按“需要重新加载”处理。
PERSON_DEPTH_MODEL_RELOAD_IDLE_SECONDS = 240.0
PERSON_DEPTH_WARM_CHUNK_BYTES = 16 * 1024 * 1024


@dataclass(frozen=True)
class PersonDepthResult:
    content: bytes
    width: int
    height: int
    bit_depth: int


class PersonDepthWorkerError(RuntimeError):
    pass


class PersonDepthWorkerClient:
    """Serialize requests through one persistent external worker process."""

    def __init__(self, component_manager: PersonDepthComponentManager, *, timeout: float = 600.0) -> None:
        self.component_manager = component_manager
        self.timeout = float(timeout)
        self._lock = threading.RLock()
        self._process: Optional[subprocess.Popen[str]] = None
        self._responses: queue.Queue[dict[str, object]] = queue.Queue()
        self._reader: Optional[threading.Thread] = None
        self._stderr_lines: queue.Queue[str] = queue.Queue(maxsize=100)
        self._component_root: Optional[Path] = None
        self._last_model_use = 0.0

    @staticmethod
    def _warm_files(paths: list[Path]) -> None:
        """顺序读取组件文件进入系统文件缓存。

        worker 通过 mmap 加载权重、通过映像映射加载 torch/CUDA DLL，冷缓存时按页随机读盘。
        组件位于机械硬盘时，实测 1.8GB 权重冷加载首个请求约 232 秒；先顺序读取约 35 秒，
        随后推理约 6 秒。文件已在缓存中时，读取只需数百毫秒到一两秒。
        """
        buffer = memoryview(bytearray(PERSON_DEPTH_WARM_CHUNK_BYTES))
        for path in paths:
            try:
                with path.open("rb", buffering=0) as stream:
                    while stream.readinto(buffer):
                        pass
            except OSError:
                # 缺失或不可读文件交给 worker 报告准确错误，预读不能改变原有失败语义。
                continue

    @staticmethod
    def _component_files(*directories: Path) -> list[Path]:
        files: list[Path] = []
        for directory in directories:
            if directory.is_dir():
                files.extend(sorted(path for path in directory.rglob("*") if path.is_file()))
        return files

    def _warm_for_new_process(self, root: Path, command: list[str]) -> None:
        executable = Path(command[0]).resolve()
        files: list[Path] = []
        if executable.is_file() and executable.is_relative_to(root.resolve()):
            # 只预读实际启动的组件 worker 及其 _internal 运行库，不读取未使用的旧 worker。
            files = [executable, *self._component_files(executable.parent / "_internal")]
        self._warm_files([*files, *self._component_files(root / "models")])

    def _warm_models_before_reload(self) -> None:
        root = self._component_root
        if root is None or not self._last_model_use:
            return
        if time.monotonic() - self._last_model_use < PERSON_DEPTH_MODEL_RELOAD_IDLE_SECONDS:
            return
        self._warm_files(self._component_files(root / "models"))

    def close(self) -> None:
        with self._lock:
            process = self._process
            self._process = None
            if process and process.poll() is None:
                try:
                    assert process.stdin is not None
                    process.stdin.write(json.dumps({"op": "shutdown"}) + "\n")
                    process.stdin.flush()
                    process.wait(timeout=3)
                except Exception:  # noqa: BLE001
                    process.kill()
                    process.wait(timeout=3)

    @staticmethod
    def _worker_override_source() -> Optional[Path]:
        configured = str(os.getenv("CANVAS_PERSON_DEPTH_WORKER_OVERRIDE") or "").strip()
        if configured:
            return Path(configured).expanduser().resolve()
        if getattr(sys, "frozen", False):
            return Path(sys.executable).resolve().parent / "worker-overlays/person-depth-worker-512.exe"
        return None

    @staticmethod
    def _source_worker_command(root: Path) -> Optional[list[str]]:
        if getattr(sys, "frozen", False) or os.getenv("CANVAS_PERSON_DEPTH_WORKER_OVERRIDE"):
            return None
        source = Path(__file__).resolve().parents[1] / "person_depth_worker/worker.py"
        if source.is_file():
            return [sys.executable, str(source), "--component-root", str(root), "--stdio"]
        return None

    def _worker_command_with_override(self, command: list[str], root: Path) -> list[str]:
        source = self._worker_override_source()
        if source is None:
            return command
        target = root / "runtime/person-depth-worker-512-vram.exe"
        if target.is_file() and sha256_file(target) == PERSON_DEPTH_WORKER_512_SHA256:
            return [str(target), *command[1:]]
        if not source.is_file() and not os.getenv('CANVAS_PERSON_DEPTH_WORKER_OVERRIDE'):
            from .optional_assets import worker_asset
            try:
                source = worker_asset('person-depth', target)
            except Exception as exc:
                raise PersonDepthComponentUnavailable('人物深度程序自动补齐失败，可再次生成以重试：' + str(exc)[:180]) from exc
        if not source.is_file() or sha256_file(source) != PERSON_DEPTH_WORKER_512_SHA256:
            raise PersonDepthComponentUnavailable("512 人物深度 worker 缺失或校验失败")
        if not target.is_file() or sha256_file(target) != PERSON_DEPTH_WORKER_512_SHA256:
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_name(target.name + "." + uuid.uuid4().hex + ".tmp")
            try:
                shutil.copyfile(source, temporary)
                if sha256_file(temporary) != PERSON_DEPTH_WORKER_512_SHA256:
                    raise PersonDepthComponentUnavailable("512 人物深度 worker 复制校验失败")
                os.replace(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)
        return [str(target), *command[1:]]

    def _start(self) -> None:
        if self._process and self._process.poll() is None:
            return
        root = self.component_manager.installation_path()
        if root is None:
            raise PersonDepthComponentUnavailable("高精度人物深度组件尚未就绪")
        command = self._source_worker_command(root)
        if command is None:
            original = self.component_manager.worker_command()
            command = [*self._worker_command_with_override(original, root), "--stdio"]
        # 新进程首个推理会导入运行库并加载全部权重；先顺序预读，避免机械硬盘随机读长时间无响应。
        self._warm_for_new_process(root, command)
        self._component_root = root
        self._last_model_use = 0.0
        self._responses = queue.Queue()
        self._stderr_lines = queue.Queue(maxsize=100)
        environment = os.environ.copy()
        environment["PYTHONUTF8"] = "1"
        environment["PYTHONIOENCODING"] = "utf-8"
        self._process = subprocess.Popen(
            command,
            cwd=str(root),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            env=environment,
        )
        self._reader = threading.Thread(target=self._read_stdout, args=(self._process, self._responses), name="person-depth-worker-reader", daemon=True)
        self._reader.start()
        threading.Thread(target=self._read_stderr, args=(self._process, self._stderr_lines), name="person-depth-worker-stderr", daemon=True).start()
        hello = self._request({"op": "hello"}, start=False, timeout=60.0)
        if int(hello.get("protocol_version") or 0) != PERSON_DEPTH_PROTOCOL_VERSION:
            self.close()
            raise PersonDepthWorkerError("高精度人物深度 worker 协议版本不匹配")

    def _read_stdout(self, process, responses) -> None:
        if not process or not process.stdout:
            return
        try:
            for line in process.stdout:
                try:
                    payload = json.loads(line)
                    if isinstance(payload, dict):
                        responses.put(payload)
                except ValueError:
                    continue
        finally:
            # 进程退出立即唤醒等待者；旧进程只能写入自己的响应队列。
            responses.put({"_worker_exited": True})

    def _read_stderr(self, process, stderr_lines) -> None:
        if not process or not process.stderr:
            return
        for line in process.stderr:
            clean = line.strip()
            if not clean:
                continue
            if stderr_lines.full():
                try:
                    stderr_lines.get_nowait()
                except queue.Empty:
                    pass
            stderr_lines.put_nowait(clean)

    def _stderr_detail(self) -> str:
        lines: list[str] = []
        while True:
            try:
                lines.append(self._stderr_lines.get_nowait())
            except queue.Empty:
                break
        return " | ".join(lines[-8:])

    def _request(
        self,
        payload: dict[str, object],
        *,
        start: bool = True,
        timeout: Optional[float] = None,
    ) -> dict[str, object]:
        if start:
            self._start()
        process = self._process
        if not process or process.poll() is not None or not process.stdin:
            raise PersonDepthWorkerError("高精度人物深度 worker 未运行")
        request_id = str(payload.get("id") or uuid.uuid4().hex)
        payload["id"] = request_id
        try:
            process.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
            process.stdin.flush()
        except OSError as exc:
            self.close()
            raise PersonDepthWorkerError("高精度人物深度 worker 连接中断，请重新生成") from exc
        wait_seconds = float(timeout if timeout is not None else self.timeout)
        deadline = time.monotonic() + wait_seconds
        try:
            while True:
                response = self._responses.get(timeout=max(0.0, deadline - time.monotonic()))
                if response.get("_worker_exited"):
                    detail = self._stderr_detail()
                    raise PersonDepthWorkerError("高精度人物深度 worker 已退出，请重新生成" + (f"：{detail}" if detail else ""))
                if str(response.get("id") or "") != request_id:
                    continue
                if not response.get("ok"):
                    raise PersonDepthWorkerError(str(response.get("error") or "高精度人物深度推理失败"))
                return response
        except PersonDepthWorkerError:
            # 加载异常可能留下半初始化模型，不能继续复用故障进程。
            self.close()
            raise
        except queue.Empty as exc:
            detail = self._stderr_detail()
            self.close()
            message = "高精度人物深度 worker 响应超时"
            if detail:
                message += f"：{detail}"
            raise PersonDepthWorkerError(message) from exc

    def estimate(self, content: bytes, *, bit_depth: int = 8) -> PersonDepthResult:
        if bit_depth not in {8, 16}:
            raise ValueError("高精度人物深度输出位深只支持 8 或 16")
        with self._lock, tempfile.TemporaryDirectory(prefix="shiyin-person-depth-") as temp_root:
            root = Path(temp_root)
            input_path = root / "input.png"
            output_path = root / "depth.png"
            input_path.write_bytes(content)
            if self._process and self._process.poll() is None:
                # 运行中的 worker 空闲卸载模型后会重新读取权重，同样先顺序预读。
                self._warm_models_before_reload()
            response = self._request(
                {
                    "op": "estimate",
                    "input": str(input_path),
                    "output": str(output_path),
                    "bit_depth": bit_depth,
                }
            )
            # worker 在推理结束时重新计时空闲卸载，客户端按同一时刻判断下次是否需要预读。
            self._last_model_use = time.monotonic()
            if not output_path.is_file():
                raise PersonDepthWorkerError("高精度人物深度 worker 未生成输出文件")
            result = output_path.read_bytes()
            if not result:
                raise PersonDepthWorkerError("高精度人物深度 worker 输出为空")
            return PersonDepthResult(
                content=result,
                width=int(response.get("width") or 0),
                height=int(response.get("height") or 0),
                bit_depth=int(response.get("bit_depth") or bit_depth),
            )
