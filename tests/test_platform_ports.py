import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest


ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("local_management", [False, True], ids=["accounts","development"])
def test_platform_uses_two_listeners_and_separate_sessions(tmp_path, local_management):
    reservations = [socket.socket(), socket.socket()]
    for reservation in reservations:
        reservation.bind(("127.0.0.1", 0))
    user_port, admin_port = [item.getsockname()[1] for item in reservations]
    for reservation in reservations:
        reservation.close()
    user_origin = f"http://127.0.0.1:{user_port}"
    admin_origin = f"http://127.0.0.1:{admin_port}"
    data = tmp_path / "data"
    environment = {key: value for key, value in os.environ.items() if not key.startswith("CANVAS_")}
    environment.update(CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    with (tmp_path / "server.log").open("wb") as log:
        process = subprocess.Popen([
            sys.executable, "-X", "utf8", "backend_entry.py", "--runtime-mode", "server",
            "--host", "127.0.0.1", "--port", str(user_port), "--admin-port", str(admin_port),
            "--data-dir", str(data), *(["--local-management"] if local_management else []),
        ], cwd=ROOT, env=environment, stdout=log, stderr=log)
        try:
            with httpx.Client(trust_env=False, follow_redirects=False, timeout=8) as browser:
                deadline = time.monotonic() + 40
                while time.monotonic() < deadline:
                    assert process.poll() is None, (tmp_path / "server.log").read_text(encoding="utf-8")
                    try:
                        if all(browser.get(origin + "/api/health").status_code == 200
                               for origin in (user_origin, admin_origin)):
                            break
                    except httpx.TransportError:
                        pass
                    time.sleep(.1)
                else:
                    raise AssertionError("两个监听端口未就绪")
                state = json.loads((data / "run/backend.json").read_text())
                assert state["pid"] == process.pid
                assert state["port"] == user_port and state["admin_port"] == admin_port

                def post(origin, path, body=None):
                    return browser.post(origin + path, headers={"Origin": origin}, json=body)

                if local_management:
                    assert not (data / "system/setup-token.txt").exists()
                    assert browser.get(admin_origin + "/").headers["location"].endswith("#/toolbox")
                    assert browser.get(admin_origin + "/login").headers["location"].endswith("#/toolbox")
                    assert browser.get(admin_origin + "/static/admin-console.html").status_code == 200
                    brands = "/api/admin/platform/styles/brands"
                    response = post(admin_origin, brands, {"name":"开发品牌", "tone":"自然"})
                    assert response.status_code == 201, response.text
                    assert not browser.cookies
                    assert browser.get(admin_origin + brands, headers={"Host":"elsewhere.invalid"}).status_code == 403
                    assert browser.get(admin_origin + brands, headers={"X-Forwarded-For":"203.0.113.10"}).status_code == 403
                    assert not browser.get(user_origin + "/api/account/setup").json()["needs_setup"]
                    assert browser.get(user_origin + "/api/platform/material-studio").status_code == 401
                    member = post(user_origin, "/api/account/register", {"account":"Creator", "password":"pw"})
                    assert member.status_code == 201, member.text
                    assert browser.get(user_origin + "/api/account/me").json()["account"]["role"] == "user"
                    assert browser.get(user_origin + "/api/platform/material-studio").status_code == 200
                    assert browser.get(user_origin + brands).status_code == 404
                    assert len(browser.get(admin_origin + brands).json()["items"]) == 2
                    return

                # 一个浏览器 Cookie 容器同时登录管理端和普通端，身份不能互相覆盖。
                setup = (data / "system/setup-token.txt").read_text().strip()
                created = post(admin_origin, "/api/account/register", {
                    "account": "Admin", "password": "pw", "setup_token": setup,
                })
                assert created.status_code == 201, created.text
                assert "shiying_admin_session=" in created.headers["set-cookie"]
                assert post(user_origin, "/api/account/register", {"account": "Creator", "password": "pw"}).status_code == 201
                assert browser.get(user_origin + "/api/account/me").json()["account"]["is_admin"] is False
                assert browser.get(admin_origin + "/api/account/me").json()["account"]["is_admin"] is True
                with httpx.Client(trust_env=False, cookies={
                    "shiying_admin_session": browser.cookies.get("canvas_account_session"),
                }) as forged:
                    assert forged.get(admin_origin + "/api/admin/platform/overview").status_code == 403
                assert "frame-ecommerce" in browser.get(user_origin + "/").text
                assert browser.get(admin_origin + "/").headers["location"] == "/static/admin-console.html#/overview"
                assert browser.get(admin_origin + "/login").headers["location"] == "/"
                assert browser.get(admin_origin + "/api/account/setup").json()["admin_login"] is True
                assert browser.get(user_origin + "/api/account/setup").json()["admin_login"] is False

                for path in ("/static/admin-console.html", "/api/providers", "/api/admin/platform/overview", "/api/agent/v1/health"):
                    assert browser.get(user_origin + path).status_code == 404, path
                assert browser.get(admin_origin + "/static/ecommerce.html").status_code == 404
                # 共用素材库页面在管理端使用管理会话；同一浏览器的美工身份保持独立。
                assert browser.get(admin_origin + "/static/asset-manager.html").status_code == 200
                assert browser.get(user_origin + "/static/asset-manager.html").status_code == 200
                for origin in (admin_origin, user_origin):
                    library = browser.get(origin + "/api/asset-library")
                    assert library.status_code == 200, library.text
                    assert any(item["id"] == "public" for item in library.json()["library"]["libraries"])
                assert browser.get(admin_origin + "/api/admin/platform/overview").status_code == 200
                # Host 和转发头不能把用户监听端伪装成管理监听端。
                assert browser.get(user_origin + "/api/providers", headers={
                    "Host": f"127.0.0.1:{admin_port}", "X-Forwarded-Port": str(admin_port),
                }).status_code == 404
                assert browser.get(admin_origin + "/api/providers", headers={"Origin": user_origin}).status_code == 403
                rejected = post(admin_origin, "/api/account/login", {"account": "Creator", "password": "pw"})
                assert rejected.status_code == 403 and "set-cookie" not in rejected.headers
                assert post(admin_origin, "/api/account/register", {"account": "Other", "password": "pw"}).status_code == 403
                assert post(user_origin, "/api/account/logout").status_code == 200
                assert browser.get(user_origin + "/api/account/me").status_code == 401
                assert browser.get(admin_origin + "/api/account/me").status_code == 200
                assert post(user_origin, "/api/account/login", {"account": "Admin", "password": "pw"}).status_code == 200
                assert browser.get(user_origin + "/api/providers").status_code == 404
                assert post(admin_origin, "/api/account/logout").status_code == 200
                assert browser.get(admin_origin + "/api/account/me").status_code == 401
                assert browser.get(user_origin + "/api/account/me").status_code == 200
                capabilities = browser.get(user_origin + "/api/runtime/capabilities").json()
                assert capabilities["surface"] == "user" and capabilities["admin_port"] == admin_port
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=15)


def test_admin_port_conflict_does_not_leave_user_listener_running(tmp_path):
    with socket.socket() as occupied, socket.socket() as available:
        occupied.bind(("127.0.0.1", 0))
        occupied.listen()
        available.bind(("127.0.0.1", 0))
        admin_port, user_port = occupied.getsockname()[1], available.getsockname()[1]
        available.close()
        environment = {key: value for key, value in os.environ.items() if not key.startswith("CANVAS_")}
        environment.update(CANVAS_RUNTIME_MODE="server", CANVAS_HOST="127.0.0.1",
                           CANVAS_PORT=str(user_port), CANVAS_ADMIN_PORT=str(admin_port),
                           CANVAS_DATA_DIR=str(tmp_path / "data"))
        result = subprocess.run([
            sys.executable, "-c",
            "from fastapi import FastAPI; from canvas_core.runtime import run_uvicorn; run_uvicorn(FastAPI())",
        ], cwd=ROOT, env=environment, capture_output=True, timeout=15)
        assert result.returncode != 0
        with socket.socket() as probe:
            assert probe.connect_ex(("127.0.0.1", user_port)) != 0
