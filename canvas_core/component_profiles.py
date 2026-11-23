from __future__ import annotations

import math
import os
import platform
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from typing import Mapping, Optional, Sequence


@dataclass(frozen=True)
class RuntimeCapabilities:
    os: str
    arch: str
    accelerator: str
    gpu_name: str = ""
    gpu_memory_bytes: int = 0
    compute_capability: float = 0.0
    driver_version: str = ""
    gpu_uuid: str = ""
    gpu_index: int = -1

    def public_dict(self) -> dict[str, object]:
        return {
            "os": self.os,
            "arch": self.arch,
            "accelerator": self.accelerator,
            "gpu_name": self.gpu_name,
            "gpu_memory_bytes": self.gpu_memory_bytes,
            "compute_capability": self.compute_capability,
            "driver_version": self.driver_version,
            "gpu_uuid": self.gpu_uuid,
            "gpu_index": self.gpu_index,
        }


def _normalized_arch(value: str) -> str:
    value = value.strip().lower()
    if value in {"amd64", "x64", "x86_64"}:
        return "x86_64"
    if value in {"arm64", "aarch64"}:
        return "arm64"
    return value


# nvidia-smi 每次约 50–70ms：启动时四个组件管理器和深度档位选择各调一次，深度状态接口
# 每次请求还会再调。显卡清单在进程生命周期内基本不变，所以按可执行文件路径缓存原始输出；
# 失败或超时只缓存 60 秒，驱动暂时无响应时稍后仍能恢复检测。
NVIDIA_SMI_FAILURE_RETRY_SECONDS = 60.0
_NVIDIA_SMI_CACHE: dict[str, tuple[Optional[str], float]] = {}
_NVIDIA_SMI_LOCK = threading.Lock()


def _query_nvidia_smi(executable: str) -> Optional[str]:
    # 持锁执行子进程：并发首次调用排队复用同一次结果，而不是各自再起一个 nvidia-smi。
    with _NVIDIA_SMI_LOCK:
        cached = _NVIDIA_SMI_CACHE.get(executable)
        if cached is not None and time.monotonic() < cached[1]:
            return cached[0]
        stdout: Optional[str] = None
        try:
            result = subprocess.run(
                [
                    executable,
                    "--query-gpu=name,memory.total,compute_cap,driver_version,uuid,index",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
                check=False,
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
            )
            if result.returncode == 0:
                stdout = str(result.stdout or "")
        except (OSError, ValueError, subprocess.SubprocessError):
            stdout = None
        expires = math.inf if stdout is not None else time.monotonic() + NVIDIA_SMI_FAILURE_RETRY_SECONDS
        _NVIDIA_SMI_CACHE[executable] = (stdout, expires)
        return stdout


def refresh_runtime_devices() -> list[RuntimeCapabilities]:
    """显式重新检测显卡（例如管理员点击重试安装），丢弃进程内缓存后立即重查。"""
    with _NVIDIA_SMI_LOCK:
        _NVIDIA_SMI_CACHE.clear()
    return probe_runtime_devices()


def probe_runtime_capabilities() -> RuntimeCapabilities:
    return probe_runtime_devices()[0]


def probe_runtime_devices() -> list[RuntimeCapabilities]:
    system = platform.system().strip().lower()
    capabilities = RuntimeCapabilities(system, _normalized_arch(platform.machine()), "cpu")
    if system != "windows":
        return [capabilities]
    executable = shutil.which("nvidia-smi")
    if not executable:
        system_root = os.environ.get("SystemRoot", r"C:\Windows")
        candidates = [os.path.join(system_root, 'System32', 'nvidia-smi.exe'),
                      os.path.join(os.environ.get('ProgramFiles', r'C:\Program Files'),
                                   'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')]
        executable = next((candidate for candidate in candidates if os.path.isfile(candidate)), None)
    if not executable:
        return [capabilities]
    stdout = _query_nvidia_smi(executable)
    if stdout is None:
        return [capabilities]
    try:
        devices = []
        # CUDA_VISIBLE_DEVICES 每次调用现读，缓存的只是 nvidia-smi 原始输出。
        visible = os.getenv('CUDA_VISIBLE_DEVICES')
        allowed = {part.strip() for part in visible.split(',')} if visible is not None else None
        for row in stdout.splitlines():
            fields = [part.strip() for part in row.split(',')]
            if len(fields) < 6:
                continue
            try:
                memory_mib = int(float(fields[1]))
                compute = float(fields[2]) if re.fullmatch(r'\d+(?:\.\d+)?', fields[2]) else 0.0
                index = int(fields[5])
            except ValueError:
                continue
            if allowed is not None and str(index) not in allowed and fields[4] not in allowed:
                continue
            devices.append(RuntimeCapabilities(
                system, capabilities.arch, 'cuda', gpu_name=fields[0],
                gpu_memory_bytes=memory_mib * 1024 * 1024,
                compute_capability=compute, driver_version=fields[3],
                gpu_uuid=fields[4], gpu_index=index,
            ))
        return devices or [capabilities]
    except (OSError, ValueError, subprocess.SubprocessError):
        return [capabilities]


def compatible_variants(
    variants: Sequence[Mapping[str, object]], capabilities: RuntimeCapabilities
) -> list[dict[str, object]]:
    matches: list[dict[str, object]] = []
    for raw in variants:
        variant = dict(raw)
        constraints = variant.get("constraints")
        constraints = dict(constraints) if isinstance(constraints, Mapping) else {}
        expected_os = str(constraints.get("os") or "").lower()
        expected_arch = _normalized_arch(str(constraints.get("arch") or ""))
        accelerator = str(constraints.get("accelerator") or "cpu").lower()
        if expected_os and expected_os != capabilities.os:
            continue
        if expected_arch and expected_arch != capabilities.arch:
            continue
        if accelerator != capabilities.accelerator and accelerator != "cpu":
            continue
        if accelerator == "cuda":
            if capabilities.compute_capability < float(constraints.get("min_compute_capability") or 0):
                continue
            maximum_compute = float(constraints.get("max_compute_capability") or 0)
            if maximum_compute and capabilities.compute_capability > maximum_compute:
                continue
            if capabilities.gpu_memory_bytes < int(constraints.get("min_gpu_memory_bytes") or 0):
                continue
            minimum_driver = str(constraints.get("min_driver_version") or "").strip()
            if minimum_driver and _version_tuple(capabilities.driver_version) < _version_tuple(minimum_driver):
                continue
        matches.append(variant)
    return sorted(matches, key=lambda item: int(item.get("priority") or 0), reverse=True)


def _version_tuple(value: str) -> tuple[int, ...]:
    parts = [int(part) for part in re.findall(r"\d+", value)]
    return tuple(parts or [0])


def select_variant(
    variants: Sequence[Mapping[str, object]], capabilities: RuntimeCapabilities
) -> dict[str, object]:
    matches = compatible_variants(variants, capabilities)
    if not matches:
        raise ValueError(
            f"没有适用于 {capabilities.os}/{capabilities.arch}/{capabilities.accelerator} 的运行时"
        )
    return matches[0]
