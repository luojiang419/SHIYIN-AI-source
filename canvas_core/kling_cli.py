from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

from canvas_core import kling_runtime


KLING_PACKAGES = {
    "china": "@klingai/cli-cn",
    "global": "@klingai/cli-global",
}
KLING_NPM_REGISTRY = "https://registry.npmjs.org"
_SAFE_ARGUMENT_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
_WINDOWS_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
_SUCCESS_STATUSES = {
    "completed",
    "partial_completed",
    "succeed",
    "succeeded",
    "success",
    "done",
}
_FAILURE_STATUSES = {"failed", "cancelled", "canceled", "error"}
_KLING_VIDEO_3_MODEL = re.compile(r"^kling-video-v3(?:[._-]?0)(?:$|[._-])", re.IGNORECASE)
_KLING_VIDEO_3_DURATIONS = tuple(str(value) for value in range(3, 16))
_KLING_UPLOAD_LOCK = threading.Lock()
_KLING_UPLOAD_RETRY_DELAYS = (2.0, 4.0, 8.0, 16.0)
_LOGGER = logging.getLogger(__name__)


def _kling_argument_allowed_values(
    model_name: str,
    argument_name: str,
    allowed_values: Sequence[Any],
) -> list[str]:
    values = [_text(value) for value in allowed_values if _text(value)]
    # 官方 CLI 0.1.3 的 Video 3.0 / 3.0 Omni / 3.0 Turbo 均支持 3–15 秒。
    # 对服务端旧能力缓存做模型级兼容，但不能放宽仍只支持 5/10 秒的 2.x 模型。
    if argument_name.lower() == "duration" and _KLING_VIDEO_3_MODEL.search(_text(model_name)):
        return list(_KLING_VIDEO_3_DURATIONS)
    return values


class KlingCliError(RuntimeError):
    def __init__(self, message: str, *, exit_code: int | None = None, raw_output: str = ""):
        super().__init__(message)
        self.exit_code = exit_code
        self.raw_output = raw_output


def kling_reference_slots(model: Mapping[str, Any], kind: str = "image") -> list[dict[str, Any]]:
    return [spec for spec in _maps(model.get("inputs"))
            if re.fullmatch(rf"{kind}_\d+", _text(spec.get("name")))
            or (kind == "image" and _text(spec.get("name")) in {"first_image", "tail_image"})]


def validate_kling_references(
    model: Mapping[str, Any], *, image_count: int, video_count: int = 0,
    audio_count: int = 0, parameters: Mapping[str, Any] | None = None,
) -> None:
    # 未声明 inputs 的旧能力响应保持兼容；声明存在时严格遵循实际槽位。
    if "inputs" not in model:
        return
    for kind, label, count in (("image", "图片", image_count), ("video", "视频", video_count), ("audio", "音频", audio_count)):
        slots = kling_reference_slots(model, kind)
        if count > len(slots):
            raise KlingCliError(f"当前可灵入口 {model.get('model')} 最多支持 {len(slots)} 个{label}输入，当前为 {count} 个；请调整参考素材或选择支持全能参考的模型。")
        if any(spec.get("required") for spec in slots[count:]):
            raise KlingCliError(f"当前可灵入口 {model.get('model')} 缺少必填{label}输入。")
    cap = _map(model.get("combined_item_cap"))
    if cap.get("max_items"):
        elements = (parameters or {}).get("elements") or []
        if isinstance(elements, str):
            try:
                elements = json.loads(elements)
            except ValueError as exc:
                raise KlingCliError("可灵主体 elements 必须为 JSON 数组。") from exc
        if not isinstance(elements, list):
            raise KlingCliError("可灵主体 elements 必须为 JSON 数组。")
        total = image_count + video_count + audio_count + len(elements)
        if total > int(cap["max_items"]):
            raise KlingCliError(f"可灵全能参考素材总数最多为 {cap['max_items']}，当前为 {total}。")


def _cli_version_tuple(version: str) -> tuple[int, ...]:
    match = re.search(r"(\d+)\.(\d+)\.(\d+)", version)
    return tuple(map(int, match.groups())) if match else ()


def default_kling_process_runner(
    executable: str,
    arguments: Sequence[str],
    **kwargs: Any,
) -> subprocess.CompletedProcess[Any]:
    if os.name == "nt":
        kwargs["creationflags"] = int(kwargs.get("creationflags", 0)) | _WINDOWS_CREATE_NO_WINDOW
    return subprocess.run([executable, *arguments], **kwargs)


@dataclass(frozen=True)
class KlingCliEnvironment:
    node_path: str = ""
    npm_path: str = ""
    kling_path: str = ""
    entrypoint_path: str = ""
    version: str = ""
    error_message: str = ""

    @property
    def is_ready(self) -> bool:
        return not self.error_message and bool(self.executable)

    @property
    def executable(self) -> str:
        if self.entrypoint_path and self.node_path:
            return self.node_path
        return self.kling_path

    @property
    def argument_prefix(self) -> list[str]:
        if os.name == "nt" and self.entrypoint_path:
            return [self.entrypoint_path]
        # 单元测试会在非 Windows 主机上构造 Windows 路径；只要显式提供入口，
        # 仍保持同一安全调用方式，避免退回 shell。
        if self.entrypoint_path and self.node_path:
            return [self.entrypoint_path]
        return []

    @property
    def use_shell(self) -> bool:
        return bool(os.name == "nt" and not self.entrypoint_path and self.kling_path.lower().endswith(".cmd"))


@dataclass
class KlingCliService:
    environment: KlingCliEnvironment
    runner: Callable[..., subprocess.CompletedProcess[Any]] = field(default_factory=lambda: default_kling_process_runner)
    sleeper: Callable[[float], None] = field(default_factory=lambda: time.sleep)
    poll_interval: float = 2.5

    def capabilities(self) -> dict[str, Any]:
        return parse_kling_capabilities(self._invoke_json(["who_am_i", "--quiet"], timeout=45))

    def account(self) -> dict[str, Any]:
        return parse_kling_account(self._invoke_json(["account", "--quiet"], timeout=45))

    def generate(
        self,
        *,
        command: str,
        model: Mapping[str, Any],
        prompt: str,
        images: Sequence[str],
        parameters: Mapping[str, Any],
        videos: Sequence[str] = (),
        audios: Sequence[str] = (),
        timeout_seconds: float = 900,
    ) -> dict[str, Any]:
        submitted = self.submit(
            command=command,
            model=model,
            prompt=prompt,
            images=images,
            parameters=parameters,
            videos=videos,
            audios=audios,
        )
        generation_id = submitted["generation_id"]
        credits_consumed = submitted.get("credits_consumed")
        deadline = time.monotonic() + max(1, timeout_seconds)
        last_payload: dict[str, Any] = submitted.get("raw") or {}
        while time.monotonic() < deadline:
            queried = self.query(
                generation_id,
                timeout=min(120, max(10, timeout_seconds)),
            )
            last_payload = queried.get("raw") or {}
            status = _text(queried.get("status")).lower()
            result_url = _text(queried.get("url"))
            if result_url and (not status or status in _SUCCESS_STATUSES):
                return {
                    "generation_id": generation_id,
                    "credits_consumed": credits_consumed,
                    "status": status or "completed",
                    "url": result_url,
                    "raw": last_payload,
                }
            if status in _SUCCESS_STATUSES:
                raise KlingCliError(
                    "可灵任务已完成，但响应中没有视频地址。",
                    raw_output=json.dumps(last_payload, ensure_ascii=False),
                )
            if status in _FAILURE_STATUSES:
                raise KlingCliError(
                    f"可灵视频生成失败：{queried.get('error') or status}",
                    raw_output=json.dumps(last_payload, ensure_ascii=False),
                )
            self.sleeper(self.poll_interval)
        raise KlingCliError(
            f"可灵视频任务轮询超时，可稍后使用 generationId {generation_id} 继续查询。",
            raw_output=json.dumps(last_payload, ensure_ascii=False),
        )

    def submit(
        self,
        *,
        command: str,
        model: Mapping[str, Any],
        prompt: str,
        images: Sequence[str],
        parameters: Mapping[str, Any],
        videos: Sequence[str] = (),
        audios: Sequence[str] = (),
    ) -> dict[str, Any]:
        if command not in {"text_to_video", "image_to_video", "omni_ref_video"}:
            raise KlingCliError(f"不支持的可灵视频命令：{command}")
        model_name = _text(model.get("model"))
        if not model_name:
            raise KlingCliError("提交可灵视频前必须选择动态返回的模型。")
        if command == "image_to_video" and not any(_text(value) for value in images):
            raise KlingCliError("可灵图生视频至少需要一张参考图。")
        images = [_text(value) for value in images if _text(value)]
        videos = [_text(value) for value in videos if _text(value)]
        audios = [_text(value) for value in audios if _text(value)]
        validate_kling_references(model, image_count=len(images), video_count=len(videos), audio_count=len(audios), parameters=parameters)
        version = _cli_version_tuple(self.environment.version)
        if command == "omni_ref_video" and version and version < (0, 2, 1):
            raise KlingCliError("可灵全能参考需要 CLI 0.2.1 或更新版本，请重新连接可灵以升级内置组件。")
        reference_arguments: list[str] = []
        if command == "image_to_video":
            slots = kling_reference_slots(model)
            for index, image in enumerate(images):
                name = _text(slots[index].get("name")) if slots else ""
                if slots and version >= (0, 2, 1):
                    reference_arguments.extend(["--input", f"{name}={image}"])
                else:
                    reference_arguments.extend(["--tailImage" if name == "tail_image" else "--image", image])
        elif command == "omni_ref_video":
            for kind, values in (("image", images), ("video", videos), ("audio", audios)):
                for value in values:
                    reference_arguments.extend([f"--{kind}", value])
        arguments: list[str] = []
        specs = {
            _text(spec.get("name")): spec
            for spec in _maps(model.get("arguments"))
            if _text(spec.get("name")) not in {"", "prompt"}
        }
        for name, raw_value in parameters.items():
            if name not in specs or not _SAFE_ARGUMENT_NAME.fullmatch(name):
                continue
            value = _argument_text(raw_value)
            if not value:
                continue
            allowed_values = _kling_argument_allowed_values(
                model_name,
                name,
                specs[name].get("allowed_values", []),
            )
            if allowed_values and value not in allowed_values:
                raise KlingCliError(
                    f"可灵参数 {name} 的值 {value} 不在当前模型允许范围：{', '.join(allowed_values)}"
                )
            arguments.extend([f"--{name}", value])
        # 所有参数先校验，再上传；只给生成命令传 URL，避开官方 CLI 内部的并发上传。
        arguments = [
            command, "--quiet", "--model", model_name,
            *self._resolve_reference_arguments(reference_arguments),
            *arguments, prompt.strip(),
        ]

        submitted = _body(self._invoke_json(arguments, timeout=120))
        generation_id = _text(
            _find_value(submitted, ("generationId", "generation_id", "generationID"))
        )
        if not generation_id:
            raise KlingCliError(
                "可灵提交响应缺少 generationId，不能继续轮询。",
                raw_output=json.dumps(submitted, ensure_ascii=False),
            )
        credits_consumed = _find_value(submitted, ("creditsConsumed", "credits_consumed"))
        return {
            "generation_id": generation_id,
            "credits_consumed": credits_consumed,
            "status": "submitted",
            "raw": submitted,
        }

    def _resolve_reference_arguments(self, arguments: Sequence[str]) -> list[str]:
        resolved: list[str] = []
        uploaded: dict[str, str] = {}
        for index in range(0, len(arguments), 2):
            flag, value = arguments[index:index + 2]
            name, path = value.split("=", 1) if flag == "--input" else ("", value)
            if not re.match(r"^https?://", path):
                if path not in uploaded:
                    uploaded[path] = self._upload_local_reference(path)
                path = uploaded[path]
            resolved.extend([flag, f"{name}={path}" if name else path])
        return resolved

    def _upload_local_reference(self, path: str) -> str:
        # 服务实例由每个任务单独创建，共用锁才能限制不同画布任务的上传并发。
        # 锁覆盖退避和成功后的间隔，其他任务不会在冷却期间继续挤占上传请求。
        with _KLING_UPLOAD_LOCK:
            for attempt in range(len(_KLING_UPLOAD_RETRY_DELAYS) + 1):
                try:
                    payload = self._invoke_json(["file_upload", "--quiet", path], timeout=120)
                except KlingCliError as exc:
                    if not _is_upload_rate_limit(exc):
                        raise
                    if attempt == len(_KLING_UPLOAD_RETRY_DELAYS):
                        raise KlingCliError(
                            "可灵参考素材上传持续限流，自动重试已耗尽；请稍后重试。生成任务尚未提交。",
                            exit_code=exc.exit_code, raw_output=exc.raw_output,
                        ) from exc
                    delay = _KLING_UPLOAD_RETRY_DELAYS[attempt]
                    _LOGGER.warning("可灵参考素材上传限流，%.0f秒后重试（%d/%d）：%s",
                                    delay, attempt + 1, len(_KLING_UPLOAD_RETRY_DELAYS), path)
                    self.sleeper(delay)
                    continue
                url = _uploaded_reference_url(_body(payload))
                if not url:
                    raise KlingCliError("可灵参考素材上传响应缺少有效URL，生成任务尚未提交。",
                                        raw_output=json.dumps(payload, ensure_ascii=False))
                self.sleeper(1.0)
                return url
        raise AssertionError("可灵上传重试循环未返回结果")

    def query(
        self,
        generation_id: str,
        *,
        timeout: float = 120,
    ) -> dict[str, Any]:
        clean_id = _text(generation_id)
        if not clean_id:
            raise KlingCliError("查询可灵视频任务前必须提供 generationId。")
        queried = _body(
            self._invoke_json(
                ["query_tasks", "--quiet", clean_id],
                timeout=max(10, min(120, timeout)),
            )
        )
        status = _text(
            _find_value(queried, ("taskStatus", "task_status", "status", "state"))
        ).lower()
        message = _text(
            _find_value(
                queried,
                ("errorMessage", "error_message", "message", "failReason"),
            )
        )
        return {
            "generation_id": clean_id,
            "status": status,
            "url": _result_url(queried),
            "error": message if status in _FAILURE_STATUSES else "",
            "raw": queried,
        }

    def _invoke_json(self, arguments: Sequence[str], *, timeout: float) -> dict[str, Any]:
        if not self.environment.is_ready:
            raise KlingCliError(self.environment.error_message or "可灵 CLI 尚未就绪。")
        command_arguments = [*self.environment.argument_prefix, *arguments]
        try:
            result = self.runner(
                self.environment.executable,
                command_arguments,
                capture_output=True,
                check=False,
                shell=self.environment.use_shell,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as exc:
            raise KlingCliError("可灵服务响应超时，请检查网络或代理后重试。") from exc
        except OSError as exc:
            raise KlingCliError(f"可灵运行组件启动失败：{exc}") from exc
        stdout = _decode_output(result.stdout).strip()
        stderr = _decode_output(result.stderr).strip()
        if result.returncode != 0:
            try:
                message = _failure_message(_decode_json(stdout))
            except KlingCliError:
                message = ""
            raise KlingCliError(
                stderr or message or "可灵 CLI 执行失败。",
                exit_code=result.returncode,
                raw_output=stdout,
            )
        payload = _decode_json(stdout)
        if payload.get("ok") is False:
            message = _failure_message(payload)
            raise KlingCliError(message or "可灵 CLI 返回失败状态。", raw_output=stdout)
        return payload


def _failure_message(payload: Mapping[str, Any]) -> str:
    body = payload.get("body")
    if isinstance(body, str):
        return body.strip()
    return _text(_find_value(_body(payload), ("message", "error", "errorMessage")))


def _is_upload_rate_limit(error: KlingCliError) -> bool:
    try:
        payload = _decode_json(error.raw_output)
    except KlingCliError:
        payload = {}
    if str(payload.get("status")) == "429":
        return True
    # 可灵 MCP 也会以 HTTP 400 + 纯文本正文返回限流，不能只判断 HTTP 429。
    return bool(re.search(r"too many requests|rate[ _-]?limit|请求过于频繁|请求频率|限流",
                          f"{error}\n{error.raw_output}", re.IGNORECASE))


def _uploaded_reference_url(value: Any) -> str:
    if isinstance(value, Mapping):
        for key in ("url", "file_url", "fileUrl", "resource_url", "resourceUrl"):
            url = value.get(key)
            if isinstance(url, str) and re.match(r"^https?://", url):
                return url
        children = value.values()
    elif isinstance(value, list):
        children = value
    else:
        return ""
    return next((url for child in children if (url := _uploaded_reference_url(child))), "")


def resolve_kling_cli() -> KlingCliEnvironment:
    region = kling_runtime.selected_region()
    if region:
        node, entry = kling_runtime.find_runtime(region)
        if not entry:
            try:
                node, entry = kling_runtime.ensure_runtime(region)
            except (OSError, RuntimeError, ValueError) as exc:
                return KlingCliEnvironment(error_message=f"升级可灵连接组件失败，请重新连接：{exc}")
        node = node or shutil.which("node") or _windows_program_file("node.exe")
        return _managed_environment(node, entry)
    node_path = shutil.which("node") or _windows_program_file("node.exe")
    if not node_path:
        return KlingCliEnvironment(error_message="请选择可灵账号区域并连接，软件会自动准备组件，无需安装 Node.js 或 npm。")
    node_version = _run_version(node_path)
    if _node_major(node_version) < 18:
        return KlingCliEnvironment(
            node_path=node_path,
            error_message=f"Node.js 版本过低，需要 18 或更高版本；当前为 {node_version or '未知'}。",
        )
    npm_path = shutil.which("npm.cmd" if os.name == "nt" else "npm") or _windows_program_file("npm.cmd")
    kling_path = shutil.which("kling.cmd" if os.name == "nt" else "kling") or ""
    if not kling_path and npm_path:
        kling_path = _npm_global_kling_candidate(npm_path)
    if not kling_path or not Path(kling_path).is_file():
        return KlingCliEnvironment(
            node_path=node_path,
            npm_path=npm_path,
            error_message="请选择可灵账号区域并连接，软件会自动准备组件，无需安装 Node.js 或 npm。",
        )
    entrypoint = _find_kling_entrypoint(kling_path) if os.name == "nt" else ""
    environment = KlingCliEnvironment(
        node_path=node_path,
        npm_path=npm_path,
        kling_path=kling_path,
        entrypoint_path=entrypoint,
    )
    if environment.use_shell:
        return KlingCliEnvironment(
            node_path=node_path,
            npm_path=npm_path,
            kling_path=kling_path,
            error_message="可灵 CLI 的 Node 入口文件缺失，请重新安装可灵 CLI。",
        )
    version = _run_command_version(environment)
    if not version:
        return KlingCliEnvironment(
            node_path=node_path,
            npm_path=npm_path,
            kling_path=kling_path,
            entrypoint_path=entrypoint,
            error_message="可灵 CLI 无法执行，请尝试重新安装。",
        )
    if _cli_version_tuple(version) and _cli_version_tuple(version) < _cli_version_tuple(kling_runtime.CLI_VERSION):
        region = next((region for region, (package, _) in kling_runtime.CLI_INTEGRITY.items() if package in Path(entrypoint).parts), "")
        if region:
            try:
                # 旧全局 CLI 迁移到应用组件；复用现有 Node，不改全局 npm/PATH 或授权文件。
                kling_runtime.prepare_runtime(kling_runtime.runtime_root(), (region,), include_node=False)
                upgraded = _managed_environment(node_path, str(kling_runtime.cli_entry(kling_runtime.runtime_root(), region)))
                if not upgraded.is_ready:
                    return upgraded
                kling_runtime.select_region(region)
                return upgraded
            except (OSError, RuntimeError, ValueError) as exc:
                return KlingCliEnvironment(error_message=f"升级可灵连接组件失败，请重新连接：{exc}")
    return KlingCliEnvironment(
        node_path=node_path,
        npm_path=npm_path,
        kling_path=kling_path,
        entrypoint_path=entrypoint,
        version=version,
    )


def _managed_environment(node: str, entry: str) -> KlingCliEnvironment:
    if not node or not entry:
        return KlingCliEnvironment(error_message="可灵连接组件缺失，请重新连接以自动准备，无需安装 npm。")
    environment = KlingCliEnvironment(node_path=node, entrypoint_path=entry)
    if _node_major(_run_version(node)) < 18:
        return KlingCliEnvironment(error_message="可灵运行组件无法执行或版本过低，请重新准备组件。")
    version = _run_command_version(environment)
    if not version:
        return KlingCliEnvironment(error_message="可灵运行组件无法执行，请重新准备组件。")
    return KlingCliEnvironment(node_path=node, entrypoint_path=entry, version=version)


def install_kling_cli(region: str, npm_path: str = "") -> KlingCliEnvironment:
    # 保留调用接口；不再安装全局 npm 包，也不修改系统 Node/npm/PATH。
    try:
        node, entry = kling_runtime.ensure_runtime(region)
        environment = _managed_environment(node, entry)
        if not environment.is_ready:
            node, entry = kling_runtime.ensure_runtime(region, repair=True)
            environment = _managed_environment(node, entry)
            if not environment.is_ready:
                raise KlingCliError(environment.error_message)
        kling_runtime.select_region(region)
        return environment
    except (OSError, RuntimeError, ValueError) as exc:
        raise KlingCliError(f"准备可灵连接组件失败：{exc}") from exc


def start_kling_login(environment: KlingCliEnvironment) -> dict[str, Any]:
    if not environment.is_ready:
        raise KlingCliError(environment.error_message or "可灵 CLI 尚未就绪。")
    from canvas_core.kling_login import LOGIN_MANAGER
    try:
        return LOGIN_MANAGER.start([environment.executable, *environment.argument_prefix, "login"])
    except OSError as exc:
        raise KlingCliError(f"无法启动可灵授权：{exc}") from exc


def parse_kling_account(payload: Mapping[str, Any]) -> dict[str, Any]:
    """仅返回展示字段；不透传原始响应、凭据或未知嵌套字段。"""
    body = _body(payload)
    user = _map(body.get("user"))
    def scalar(keys):
        for source in (body, user):
            for key in keys:
                value = source.get(key)
                if isinstance(value, (str, int, float)) and not isinstance(value, bool):
                    if str(value).strip():
                        return str(value).strip()[:256]
        return None
    return {
        "user_id": scalar(("userId", "user_id")),
        "username": scalar(("userName", "username", "user_name", "nickname", "nickName")),
        "credits": scalar(("availableRemainCredits", "available_remain_credits")),
        "membership": scalar(("membershipTypeDescription", "membership_type_description", "membershipType", "membership_type")),
    }


def parse_kling_capabilities(payload: Mapping[str, Any]) -> dict[str, Any]:
    body = _body(payload)
    available = _map(body.get("availableModels") or body.get("available_models"))
    result: dict[str, list[dict[str, Any]]] = {}
    for command in ("text_to_video", "image_to_video", "omni_ref_video"):
        group = _map(available.get(command))
        models = []
        for raw_model in _maps(group.get("models")):
            model_name = _text(raw_model.get("model"))
            if not model_name:
                continue
            arguments = []
            for raw_argument in _maps(raw_model.get("arguments")):
                name = _text(raw_argument.get("name"))
                if not name:
                    continue
                arguments.append(
                    {
                        "name": name,
                        "required": raw_argument.get("required") is True,
                        "default": _text(raw_argument.get("default")),
                        "allowed_values": _kling_argument_allowed_values(
                            model_name,
                            name,
                            raw_argument.get("allowedValues")
                            or raw_argument.get("allowed_values")
                            or [],
                        ),
                        "description": _text(raw_argument.get("description")),
                    }
                )
            inputs = [
                {
                    "name": _text(raw_input.get("name")),
                    "required": raw_input.get("required") is True,
                    "description": _text(raw_input.get("description")),
                }
                for raw_input in _maps(raw_model.get("inputs"))
                if _text(raw_input.get("name"))
            ]
            models.append(
                {
                    "model": model_name,
                    "alias": _text(raw_model.get("alias")),
                    "description": _text(raw_model.get("description")),
                    "arguments": arguments,
                    "inputs": inputs,
                    "combined_item_cap": {
                        "max_items": _map(raw_model.get("combinedItemCap")).get("maxItems", 0),
                    },
                }
            )
        result[command] = models
    return {
        **result,
        "video_elements": [],
        "video_reference_supported": any(kling_reference_slots(model, "video") for model in result["omni_ref_video"]),
        "video_reference_message": "可灵全能参考支持视频输入；输入视频时长计入按秒计费的总时长。" if result["omni_ref_video"] else "可灵视频参考已移除；视频截取片段仍可用于其他支持视频输入的平台。",
    }


def _find_kling_entrypoint(kling_path: str) -> str:
    wrapper = Path(kling_path)
    candidates: list[Path] = []
    try:
        content = wrapper.read_text(encoding="utf-8", errors="ignore")
        match = re.search(r"%d[pP]0%[\\/]([^\"\r\n]+?\.js)", content)
        if match:
            candidates.append(wrapper.parent / Path(match.group(1).replace("\\", os.sep)))
    except OSError:
        pass
    for package in ("cli-cn", "cli-global", "cli"):
        candidates.append(wrapper.parent / "node_modules" / "@klingai" / package / "dist" / "cli.js")
    return next((str(path.resolve()) for path in candidates if path.is_file()), "")


def _npm_global_kling_candidate(npm_path: str) -> str:
    try:
        result = default_kling_process_runner(
            npm_path,
            ["prefix", "-g"],
            capture_output=True,
            check=False,
            shell=False,
            timeout=20,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if result.returncode != 0:
        return ""
    prefix = _decode_output(result.stdout).strip()
    if not prefix:
        return ""
    return str(Path(prefix) / ("kling.cmd" if os.name == "nt" else "bin/kling"))


def _run_command_version(environment: KlingCliEnvironment) -> str:
    try:
        result = default_kling_process_runner(
            environment.executable,
            [*environment.argument_prefix, "--version"],
            capture_output=True,
            check=False,
            shell=False,
            timeout=20,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return _decode_output(result.stdout).strip() if result.returncode == 0 else ""


def _run_version(executable: str) -> str:
    try:
        result = default_kling_process_runner(
            executable,
            ["--version"],
            capture_output=True,
            check=False,
            shell=False,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return _decode_output(result.stdout).strip() if result.returncode == 0 else ""


def _windows_program_file(filename: str) -> str:
    if os.name != "nt":
        return ""
    for root_name in ("ProgramFiles", "LOCALAPPDATA"):
        root = os.environ.get(root_name, "").strip()
        if not root:
            continue
        candidate = Path(root) / ("nodejs" if root_name == "ProgramFiles" else "Programs/nodejs") / filename
        if candidate.is_file():
            return str(candidate)
    return ""


def _node_major(version: str) -> int:
    match = re.search(r"v?(\d+)", version.strip())
    return int(match.group(1)) if match else 0


def _decode_json(output: str) -> dict[str, Any]:
    if not output:
        raise KlingCliError("可灵 CLI 未返回 JSON。")
    candidates = [output, *reversed([line.strip() for line in output.splitlines() if line.strip()])]
    for candidate in candidates:
        try:
            decoded = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(decoded, dict):
            return decoded
    raise KlingCliError("无法解析可灵 CLI JSON。", raw_output=output)


def _decode_output(value: Any) -> str:
    if isinstance(value, str):
        return value
    if not isinstance(value, (bytes, bytearray)):
        return str(value or "")
    for encoding in ("utf-8", "mbcs" if os.name == "nt" else "latin-1"):
        try:
            return bytes(value).decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return bytes(value).decode("latin-1", errors="replace")


def _body(payload: Mapping[str, Any]) -> dict[str, Any]:
    return _map(payload.get("body") or payload.get("data") or payload)


def _map(value: Any) -> dict[str, Any]:
    return dict(value) if isinstance(value, Mapping) else {}


def _maps(value: Any) -> list[dict[str, Any]]:
    return [_map(item) for item in value] if isinstance(value, list) else []


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _argument_text(value: Any) -> str:
    if value is True:
        return "true"
    if value is False:
        return "false"
    return _text(value)


def _find_value(value: Any, keys: Sequence[str]) -> Any:
    if isinstance(value, Mapping):
        for key in keys:
            if key in value:
                return value[key]
        for child in value.values():
            found = _find_value(child, keys)
            if found is not None:
                return found
    elif isinstance(value, list):
        for child in value:
            found = _find_value(child, keys)
            if found is not None:
                return found
    return None


def _result_url(payload: Mapping[str, Any]) -> str:
    works = _find_value(payload, ("works", "results", "outputs"))
    if isinstance(works, list):
        for work in works:
            if not isinstance(work, Mapping):
                continue
            url = _text(
                work.get("urlWithoutWatermark")
                or work.get("url_without_watermark")
                or work.get("url")
                or work.get("videoUrl")
                or work.get("video_url")
            )
            if url:
                return url
    return _text(
        _find_value(
            payload,
            (
                "urlWithoutWatermark",
                "url_without_watermark",
                "resultUrl",
                "result_url",
                "videoUrl",
                "video_url",
            ),
        )
    )
