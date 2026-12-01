"""使用已安装的 MiniMax H3 工作台及其运行记录。"""

import asyncio
import ctypes
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path
from urllib.parse import urlsplit

import httpx


_startup_lock = asyncio.Lock()
_started_services = {}


def local_provider(provider, base_url):
    return provider.get("id") in {"minimax-h3", "minimax-h3-workbench"} and urlsplit(base_url).hostname in {
        "localhost", "127.0.0.1", "::1", "0.0.0.0",
    }


def installed_workbenches():
    if os.name != "nt":
        return []
    import winreg

    appdata = os.environ.get("APPDATA")
    if appdata:
        try:
            location = (Path(appdata) / "MiniMax H3 Workbench/install-root.txt").read_text(encoding="utf-8").strip()
            if location:
                root = Path(location).resolve()
                if (root / "app/server.py").is_file() and runtime_python(root).is_file():
                    return [root]
        except OSError:
            pass

    uninstall = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
    installs = {}
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, uninstall, access=winreg.KEY_READ | view) as entries:
                    for index in range(winreg.QueryInfoKey(entries)[0]):
                        try:
                            with winreg.OpenKey(entries, winreg.EnumKey(entries, index)) as entry:
                                name, _ = winreg.QueryValueEx(entry, "DisplayName")
                                is_workbench = name.startswith("MiniMax H3 Workbench")
                                if not is_workbench and not name.startswith("MiniMax H3 运行时"):
                                    continue
                                location, _ = winreg.QueryValueEx(entry, "InstallLocation")
                                root = Path(location).resolve()
                                if location and (root / "app/server.py").is_file() and runtime_python(root).is_file():
                                    installs[root] = is_workbench or installs.get(root, False)
                        except OSError:
                            continue
            except OSError:
                continue
    return sorted(installs, key=installs.get, reverse=True)


def runtime_python(root):
    bundled = root / "runtime/python/python.exe"
    return bundled if bundled.is_file() else root / ".venv/Scripts/python.exe"


def cluster_only(root):
    try:
        settings = json.loads((root / "config/lan-collaboration.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return False
    return isinstance(settings, dict) and settings.get("server_enabled") is True and settings.get("cluster_only") is True


def video_workbenches():
    roots = installed_workbenches()
    return roots[:1] if roots and cluster_only(roots[0]) else roots


def assistant_profiles(root):
    try:
        settings = root / 'config/assistant-settings.json'
        preferences = json.loads(settings.read_text(encoding='utf-8-sig')) if settings.is_file() else {}
        if not isinstance(preferences, dict) or not preferences.get('enabled', True):
            return []
        rows = json.loads((root / 'config/assistant-providers.json').read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return []

    profiles = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        source_id = row.get('id')
        model = row.get('defaultModel')
        base = str(row.get('baseUrl') or '').strip()
        api_type = row.get('apiType') or 'OpenAI Chat Completions API'
        if not (source_id and model and base and row.get('enabled', True)):
            continue
        if api_type not in {'OpenAI Chat Completions API', 'OpenAI Responses API'}:
            continue
        if base != 'local://assistant' and not row.get('encryptedKey') and urlsplit(base).hostname not in {'localhost', '127.0.0.1', '::1'}:
            continue
        models = list(dict.fromkeys([model, *(row.get('models') or [])]))
        profiles.append({
            'id': 'minimax-assistant-' + hashlib.sha256(source_id.encode()).hexdigest()[:16],
            'name': row.get('name') or model, 'source_id': source_id, 'base': base,
            'api_type': api_type, 'models': models,
        })
    return profiles


async def assistant_completion(roots, profile, model, messages, fallback):
    base_url = await ensure_service(roots, fallback)
    packet = {'providerId': profile['source_id'], 'baseUrl': profile['base'],
              'apiType': profile['api_type'], 'model': model, 'messages': messages}
    async with httpx.AsyncClient(timeout=httpx.Timeout(240, connect=8), trust_env=False) as client:
        response = await client.post(f'{base_url}/api/workbench/command/chat_assistant_api', json={'request': packet})
        response.raise_for_status()
        return response.json()


def endpoint_record(root):
    try:
        data = json.loads((root / "outputs/runtime/service-endpoints.json").read_text(encoding="utf-8"))
        port = data["web_port"]
        if type(port) is int and 0 < port < 65536:
            return data.get("pid"), f"http://127.0.0.1:{port}"
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None, ""


async def running_service(roots, *, fallback=""):
    candidates = dict.fromkeys(endpoint_record(root)[1] for root in roots) if roots else [fallback]
    async with httpx.AsyncClient(timeout=1.5, trust_env=False) as client:
        for base_url in filter(None, candidates):
            try:
                response = await client.get(f"{base_url}/api/node-info")
                if response.is_success and response.json().get("api") == "minimax-compute-node":
                    return base_url
            except (httpx.HTTPError, ValueError, AttributeError):
                continue
    return ""


def runtime_environment(root):
    ignored = {"PYTHONHOME", "PYTHONPATH", "MINIMAX_SERVICE_ENDPOINTS_FILE", "MINIMAX_MANAGED_NODE",
               "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"}
    env = {key: value for key, value in os.environ.items() if key.upper() not in ignored}
    env["PYTHONNOUSERSITE"] = "1"
    env["MINIMAX_WEB_HOST"] = "127.0.0.1"
    path_key = next((key for key in env if key.upper() == "PATH"), "PATH")
    env[path_key] = str(root / "runtime/ffmpeg") + os.pathsep + env.get(path_key, "")
    return env


def pending_workbench_upgrade(root):
    executable = root / "MiniMax-H3-Workbench.exe"
    if not executable.is_file():
        return False
    version = ctypes.windll.version
    filename = str(executable)
    size = version.GetFileVersionInfoSizeW(filename, None)
    if not size:
        return False
    buffer = ctypes.create_string_buffer(size)
    info = ctypes.c_void_p()
    length = ctypes.c_uint()
    if not version.GetFileVersionInfoW(filename, 0, size, buffer):
        return False
    if not version.VerQueryValueW(buffer, "\\", ctypes.byref(info), ctypes.byref(length)):
        return False
    product_high, product_low = (ctypes.c_uint32 * 6).from_address(info.value)[4:6]
    expected = f"{product_high >> 16}.{product_high & 65535}.{product_low >> 16}"
    try:
        previous = (root / "config/service-upgrade-version.txt").read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        previous = ""
    return previous != expected


def start_service(root):
    if pending_workbench_upgrade(root):
        # 首次启动或升级由工作台先完成旧服务迁移，再提交新任务。
        process = subprocess.Popen(
            [str(root / "MiniMax-H3-Workbench.exe"), "--start-local-service"], cwd=root,
        )
        return process, True
    log_path = root / "logs/shiyin-h3-web.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("ab") as log:
        process = subprocess.Popen(
            [str(runtime_python(root)), "-u", "-X", "faulthandler", "-m", "app.server"],
            cwd=root, env=runtime_environment(root), stdin=subprocess.DEVNULL,
            stdout=log, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW,
        )
    return process, False


async def ensure_service(roots, fallback):
    base_url = await running_service(roots, fallback=fallback)
    if base_url or not roots:
        return base_url or fallback
    async with _startup_lock:
        base_url = await running_service(roots, fallback=fallback)
        if base_url:
            return base_url
        root = roots[0]
        process, desktop_start = _started_services.get(root, (None, False))
        if process is None or process.poll() is not None:
            process, desktop_start = _started_services[root] = await asyncio.to_thread(start_service, root)
        deadline = time.monotonic() + 60
        while (desktop_start or process.poll() is None) and time.monotonic() < deadline:
            pid, _ = endpoint_record(root)
            if desktop_start or pid == process.pid:
                base_url = await running_service([root])
                if base_url:
                    if desktop_start:
                        _started_services.pop(root, None)
                    return base_url
            await asyncio.sleep(0.35)
        raise RuntimeError("MiniMax H3 后台未能启动，请查看工作台安装目录下的 logs/shiyin-h3-web.log。")


def offline_catalog(root):
    command = (
        "import json; from app.workflow_center import Center; "
        "from app.h3_workflow import RESOLUTION_PRESETS; "
        "print(json.dumps({**Center().choices(), 'resolutions': list(RESOLUTION_PRESETS)}, ensure_ascii=True))"
    )
    try:
        result = subprocess.run(
            [str(runtime_python(root)), "-c", command], cwd=root, env=runtime_environment(root),
            stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=12,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        return json.loads(result.stdout.splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return {}


async def live_catalog(base_url):
    try:
        async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
            response = await client.get(f"{base_url}/api/workflows")
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, ValueError):
        return {}


def video_catalog(catalog):
    workflows = [
        {key: row.get(key) for key in ("id", "name", "route", "steps", "ready")}
        for row in catalog.get("workflows", [])
        if row.get("type") == "视频" and row.get("supported") and row.get("id") and row.get("name")
    ]
    return {"workflows": workflows, "default_workflow": catalog.get("defaults", {}).get("视频") or ""}
