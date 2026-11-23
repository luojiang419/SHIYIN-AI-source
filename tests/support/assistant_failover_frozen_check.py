"""仅对隔离 smoke 后端执行真实 HTTP 故障切换检查，不允许访问桌面用户配置。"""
import json
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import secrets
import sys
import threading

import httpx


def main():
    state_path = Path(sys.argv[1])
    state = json.loads(state_path.read_text(encoding="utf-8"))
    assert state["mode"] == "smoke" and state["host"] == "127.0.0.1"
    base = f"http://127.0.0.1:{state['port']}"
    calls = []
    all_failed = False

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append({"path": self.path, "body": body})
            failed = self.path.startswith("/primary/") or all_failed
            data = {"error": "invalid key"} if failed else {"choices": [{"message": {"content": "备用助手真实HTTP验证成功"}}]}
            encoded = json.dumps(data).encode()
            self.send_response(401 if failed else 200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers(); self.wfile.write(encoded)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with httpx.Client(base_url=base, timeout=40, trust_env=False) as client:
            assert client.get("/api/health").json()["runtime_mode"] == "smoke"
            assert client.get("/api/account/setup").json()["needs_setup"]
            response = client.post("/api/account/register", json={"account": "AssistantSmoke", "password": secrets.token_urlsafe(24)})
            response.raise_for_status()
            for provider in client.get("/api/providers").json()["providers"]:
                response = client.put(f"/api/providers/cards/{provider['id']}", json={"id": provider["id"], "enabled": False})
                response.raise_for_status()
            for name in ("primary", "backup"):
                response = client.put(f"/api/providers/cards/{name}", json={"id": name, "name": name, "base_url": f"http://127.0.0.1:{server.server_port}/{name}", "protocol": "openai", "enabled": True, "chat_models": [name + "-model"], "api_key": "smoke-fake-key"})
                response.raise_for_status()
            payload = {"provider": "primary", "model": "primary-model", "message": "原始测试需求", "retry_524": 0}
            response = client.post("/api/canvas-llm", json=payload)
            response.raise_for_status(); result = response.json()
            assert result["text"] == "备用助手真实HTTP验证成功", result
            assert result["model"] == "backup-model"
            assert result["assistant_route"]["fallback_used"]
            assert [item["path"] for item in calls] == ["/primary/v1/chat/completions", "/backup/v1/chat/completions"]
            assert all(item["body"]["messages"][-1]["content"] == payload["message"] for item in calls)
            all_failed = True
            response = client.post("/api/canvas-llm", json=payload)
            assert response.status_code == 503, response.text
            assert response.json()["detail"]["code"] == "assistant_unavailable"
            assert "smoke-fake-key" not in response.text
            error_status=response.status_code
            install=Path(r'D:\Program Files\SHIYIN AI\app\web')
            served=[]
            for name in ['js/assistant-recovery.js','js/canvas.js','js/smart-canvas.js','js/api-settings.js','js/api-settings-cards.js']:
                response=client.get('/static/'+name);response.raise_for_status()
                assert response.content==(install/name).read_bytes(),name
                served.append({'path':name,'sha256':hashlib.sha256(response.content).hexdigest()})
            for name in ['canvas.html','smart-canvas.html','index.html','api-settings.html']:
                response=client.get('/static/'+name);response.raise_for_status()
                assert ('assistant-recovery.js' in response.text) if name!='api-settings.html' else ('assistant-failover=20261026.1' in response.text)
            report = {"passed": True, "health": "ok", "runtime_mode": "smoke", "fallback_model": result["model"], "all_failed_status": error_status, "upstream_calls": len(calls), "no_external_api_called": True,'served_install_resources':served}
            (state_path.parent.parent.parent / "frozen-smoke.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps(report, ensure_ascii=False))
    finally:
        server.shutdown(); server.server_close()


if __name__ == "__main__":
    main()
