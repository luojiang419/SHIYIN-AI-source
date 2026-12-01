import asyncio
import base64
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from PIL import Image


MODEL = "qwen_image_2.1_bf16.safetensors"
TOKEN = "sk-shiying-fixture-only"
MODELS = {"object": "list", "data": [
    {"id": MODEL, "type": "image", "metadata": {"protocol": "openai_images", "output_modalities": ["image"]}},
    {"id": "minimax-h3", "type": "video", "metadata": {"protocol": "minimax_h3", "service": "main", "output_modalities": ["video", "audio"]}},
]}


class MiniMaxWorkbenchApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main = main

    def setUp(self):
        self.provider = {"id": "my-compute", "base_url": "http://node:7860/v1", "protocol": "openai", "image_models": [MODEL], "video_models": ["minimax-h3"]}
        self.client_type = httpx.AsyncClient
        self.key_patch = patch.object(self.main, "provider_env_key_value", return_value=TOKEN)
        self.key_patch.start()
        self.addCleanup(self.key_patch.stop)

    def client_factory(self, handler):
        return lambda **kwargs: self.client_type(transport=httpx.MockTransport(handler), **kwargs)

    def test_models_respect_declared_modalities_and_h3_alias(self):
        raw = {"data": [*MODELS["data"], {"id": "unusual-name", "metadata": {"output_modalities": ["image"]}}, {"id": "looks-like-image", "type": "video"}]}
        grouped, _ = self.main.parse_upstream_models(raw)
        self.assertEqual(grouped, {"image": [MODEL, "unusual-name"], "video": ["looks-like-image", "minimax-h3"], "chat": []})
        self.assertEqual(self.main.classify_upstream_model("minimax-h3"), "video")
        self.assertTrue(self.main.is_minimax_h3_provider(self.provider, "minimax-h3"))
        self.assertFalse(self.main.is_minimax_h3_provider(self.provider, "other-video"))

    def test_models_endpoint_accepts_shared_key(self):
        def handler(request):
            self.assertEqual(str(request.url), "http://node:7860/v1/models")
            self.assertEqual(request.headers["authorization"], "Bearer " + TOKEN)
            return httpx.Response(200, json=MODELS)
        with patch.object(self.main.httpx, "AsyncClient", self.client_factory(handler)):
            result = asyncio.run(self.main.fetch_models_from_upstream("node:7860/v1", "Bearer " + TOKEN))
        self.assertEqual(result["video_models"], ["minimax-h3"])
        self.assertEqual(result["image_models"], [MODEL])
        self.assertEqual(result["chat_models"], [])

    def test_h3_uses_main_service_and_key_for_submit_poll_and_download(self):
        requests = []
        def handler(request):
            requests.append((request.method, request.url.path))
            self.assertEqual(request.headers["authorization"], "Bearer " + TOKEN)
            if request.url.path == "/api/generate":
                self.assertEqual(json.loads(request.content)["mode"], "keyframes")
                return httpx.Response(200, json={"id": "job-fixture", "status": "queued"})
            self.assertEqual(request.url.path, "/api/jobs/job-fixture")
            return httpx.Response(200, json={"status": "done", "output": "/outputs/result.mp4"})
        provider = {**self.provider, "base_url": "http://node:7860/qwen/v1"}
        payload = self.main.CanvasVideoRequest(provider_id=provider["id"], model="minimax-h3", prompt="测试镜头")
        async def run():
            async with self.client_type(transport=httpx.MockTransport(handler)) as client:
                submitted = await self.main.submit_minimax_h3_video(client, payload, provider)
                queried = await self.main.query_minimax_h3_video(client, submitted["upstream_task_id"], provider)
                self.assertEqual(queried["url"], "http://node:7860/api/jobs/job-fixture/download")
                self.assertEqual(queried["_download_headers"], {"Authorization": "Bearer " + TOKEN})
        asyncio.run(run())
        self.assertEqual(requests, [("POST", "/api/generate"), ("GET", "/api/jobs/job-fixture")])
        with self.assertRaises(self.main.HTTPException):
            self.main.minimax_h3_service_base({"base_url": "http://node:8193/v1"})

    def test_local_workflow_uses_discovered_port_and_reference_route(self):
        provider = {"id": "minimax-h3", "base_url": "http://127.0.0.1:7860"}
        local_url = "http://127.0.0.1:17460"
        workflow = {"id": "preview", "name": "参考视频预览", "type": "视频",
                    "supported": True, "ready": True, "route": "REF2VA", "steps": 4}
        payload = self.main.CanvasVideoRequest(
            provider_id="minimax-h3", model="preview", prompt="测试镜头",
            images=[self.main.AIReference(url="data:image/png;base64,YQ==")],
        )
        workbench = self.main.minimax_workbench

        def handler(request):
            self.assertEqual(str(request.url), local_url + "/api/generate")
            body = json.loads(request.content)
            self.assertEqual((body["workflow_id"], body["mode"], body["steps"]), ("preview", "references", 4))
            self.assertEqual(len(body["reference_images"]), 1)
            return httpx.Response(200, json={"id": "shared-job", "status": "queued"})

        async def run():
            async with self.client_factory(handler)() as client:
                return await self.main.submit_minimax_h3_video(client, payload, provider)

        with (
            patch.object(workbench, "installed_workbenches", return_value=[Path("workbench")]),
            patch.object(workbench, "ensure_service", new=AsyncMock(return_value=local_url)),
            patch.object(workbench, "live_catalog", new=AsyncMock(return_value={"workflows": [workflow]})),
        ):
            result = asyncio.run(run())
        self.assertEqual((result["upstream_task_id"], result["base_url"]), ("shared-job", local_url))

    def test_running_job_can_be_polled_after_workbench_port_changes(self):
        local_url = "http://127.0.0.1:17460"
        ports = []

        def handler(request):
            ports.append(request.url.port)
            if request.url.port == 7860:
                return httpx.Response(404)
            return httpx.Response(200, json={"status": "done"})

        async def run():
            async with self.client_factory(handler)() as client:
                return await self.main.query_minimax_h3_video(client, "shared-job", {
                    "id": "minimax-h3", "base_url": "http://127.0.0.1:7860",
                })

        workbench = self.main.minimax_workbench
        with (
            patch.object(workbench, "installed_workbenches", return_value=[Path("workbench")]),
            patch.object(workbench, "running_service", new=AsyncMock(return_value=local_url)),
        ):
            result = asyncio.run(run())
        self.assertEqual(ports, [7860, 17460])
        self.assertEqual(result["url"], local_url + "/api/jobs/shared-job/download")

    def test_cluster_only_submits_and_polls_through_the_primary_workbench_queue(self):
        provider = {"id": "minimax-h3", "base_url": "http://127.0.0.1:7860"}
        coordinator = "http://127.0.0.1:17460"
        payload = self.main.CanvasVideoRequest(provider_id=provider["id"], model="MiniMax H3", prompt="集群路由")
        paths = []
        workbench = self.main.minimax_workbench

        def handle(request):
            self.assertEqual(request.url.port, 17460)
            self.assertNotIn("authorization", request.headers)
            paths.append(request.url.path)
            if request.url.path == "/api/lan/info":
                return httpx.Response(200, json={"cluster_only": True})
            if request.url.path == "/api/generate":
                return httpx.Response(200, json={"id": "cluster-job", "status": "queued", "lan": True})
            return httpx.Response(200, json={"status": "done", "lan": True})

        with tempfile.TemporaryDirectory() as folder:
            primary, legacy = Path(folder) / "primary", Path(folder) / "legacy"
            (primary / "config").mkdir(parents=True)
            (primary / "config/lan-collaboration.json").write_text(
                json.dumps({"server_enabled": True, "cluster_only": True}), encoding="utf-8"
            )
            with (
                patch.object(workbench, "installed_workbenches", return_value=[primary, legacy]),
                patch.object(workbench, "ensure_service", new=AsyncMock(return_value=coordinator)) as ensure,
                patch.object(self.main, "get_api_provider", return_value=provider),
                patch.object(self.main.httpx, "AsyncClient", self.client_factory(handle)),
            ):
                submitted = asyncio.run(self.main.submit_canvas_video_upstream(payload, provider))
                queried = asyncio.run(self.main.query_canvas_video_upstream({
                    "provider_id": provider["id"], "upstream_task_id": submitted["upstream_task_id"],
                    "upstream_base_url": coordinator, "submission_response": submitted["raw"],
                }))
                ensure.assert_awaited_once_with([primary], provider["base_url"])
        self.assertEqual(paths, ["/api/lan/info", "/api/generate", "/api/jobs/cluster-job"])
        self.assertEqual(queried["url"], coordinator + "/api/jobs/cluster-job/download")
        self.assertEqual(queried["_download_headers"], {})

    def test_local_resolution_catalog_controls_high_resolution_submission(self):
        native = [
            "1.38MP 21:9 - 1792x768 (768P)",
            "0.98MP 16:9 - 1344x768 (H3 原生上限)",
            "0.8MP 4:3 - 1024x768 (768P)",
            "0.6MP 1:1 - 768x768 (768P)",
            "0.8MP 3:4 - 768x1024 (768P)",
            "1.03MP 9:16 - 768x1344 (768P)",
        ]
        experimental = "2.0MP 16:9 - 1920x1088 (高显存实验)"
        config = {"resolutions": [*native, experimental]}
        provider = {"id": "minimax-h3", "base_url": "http://127.0.0.1:7860"}
        submitted = []

        def handler(request):
            if request.url.path == "/api/config":
                return httpx.Response(200, json=config)
            self.assertEqual(request.url.path, "/api/generate")
            submitted.append(json.loads(request.content)["resolution"])
            return httpx.Response(200, json={"id": "job-fixture"})

        async def run():
            async with self.client_factory(handler)() as client:
                for resolution in config["resolutions"]:
                    payload = self.main.CanvasVideoRequest(
                        provider_id="minimax-h3", model="MiniMax H3", prompt="测试镜头",
                        aspect_ratio=resolution.split()[1], resolution=resolution,
                    )
                    await self.main.submit_minimax_h3_video(client, payload, provider)

        workbench = self.main.minimax_workbench
        with (
            patch.object(workbench, "installed_workbenches", return_value=[Path("offline-h3-fixture")]),
            patch.object(workbench, "ensure_service", new=AsyncMock(return_value=provider["base_url"])),
            patch.object(workbench, "running_service", new=AsyncMock(return_value="")),
            patch.object(workbench, "offline_catalog", return_value=config),
        ):
            status = asyncio.run(self.main.local_minimax_h3_status(provider["base_url"], {}))
            self.assertTrue(status["local"])
            self.assertEqual(status["resolutions"], native)
            asyncio.run(run())
        self.assertEqual(submitted, [*native, "0.2MP 16:9 - 608x352"])

    def test_protected_video_download_cannot_fall_back_to_remote_url(self):
        def handler(request):
            self.assertEqual(request.headers["authorization"], "Bearer " + TOKEN)
            return httpx.Response(401, json={"detail": "API Key 无效或已停用"})
        with tempfile.TemporaryDirectory() as directory, patch.object(self.main.httpx, "AsyncClient", self.client_factory(handler)), patch.object(self.main, "output_path_for", return_value=str(Path(directory) / "video.mp4")):
            with self.assertRaises(self.main.HTTPException):
                asyncio.run(self.main.save_remote_video_to_output("http://node:7860/api/jobs/job/download", request_headers={"Authorization": "Bearer " + TOKEN}))

    def test_qwen_requests_inline_results_and_downloads_legacy_urls_with_key(self):
        output = io.BytesIO()
        Image.new("RGB", (64, 64)).save(output, format="PNG")
        image_bytes = output.getvalue()
        for legacy_url in (False, True):
            with self.subTest(legacy_url=legacy_url):
                downloads = []
                def handler(request):
                    self.assertEqual(request.headers["authorization"], "Bearer " + TOKEN)
                    if request.method == "POST":
                        self.assertEqual(request.url.path, "/v1/images/generations")
                        self.assertEqual(json.loads(request.content)["response_format"], "b64_json")
                        item = {"url": "http://node:7860/api/image-studio/images/image/file"} if legacy_url else {"b64_json": base64.b64encode(image_bytes).decode()}
                        return httpx.Response(200, json={"data": [item]})
                    downloads.append(request.url.path)
                    return httpx.Response(200, content=image_bytes, headers={"content-type": "image/png"})
                with patch.object(self.main, "get_api_provider", return_value=self.provider), patch.object(self.main.httpx, "AsyncClient", self.client_factory(handler)):
                    image, _ = asyncio.run(self.main.generate_ai_image("红色杯子", "512x512", "high", MODEL, provider_id="my-compute"))
                self.assertEqual(image["type"], "b64")
                self.assertEqual(base64.b64decode(image["value"]), image_bytes)
                self.assertEqual(len(downloads), int(legacy_url))

    def test_custom_provider_status_checks_the_selected_service_and_key(self):
        requests = []
        def handler(request):
            requests.append(request.url.path)
            if request.url.path == "/v1/models":
                self.assertEqual(request.headers["authorization"], "Bearer " + TOKEN)
                return httpx.Response(200, json=MODELS)
            return httpx.Response(200, json={"resolutions": ["local-resolution"], "defaults": {}})
        with patch.object(self.main, "get_api_provider_exact", return_value=self.provider), patch.object(self.main.httpx, "AsyncClient", self.client_factory(handler)):
            result = asyncio.run(self.main.minimax_h3_status("my-compute"))
        self.assertTrue(result["generation_enabled"])
        self.assertEqual(requests, ["/v1/models", "/api/config"])

    def test_workbench_image_key_is_not_forwarded_to_other_origins(self):
        requests = []
        def handler(request):
            requests.append(request)
            return httpx.Response(200, json={"data": [{"url": "https://other.example/image.png"}]})
        with patch.object(self.main, "get_api_provider", return_value=self.provider), patch.object(self.main.httpx, "AsyncClient", self.client_factory(handler)):
            with self.assertRaises(self.main.HTTPException):
                asyncio.run(self.main.generate_ai_image("红色杯子", "512x512", "high", MODEL, provider_id=self.provider["id"]))
        self.assertEqual(len(requests), 1)

    def test_frontend_uses_discovered_h3_model_and_selected_provider_status(self):
        root = Path(__file__).resolve().parent.parent
        classic = (root / "static/js/canvas.js").read_text(encoding="utf-8")
        smart = (root / "static/js/smart-canvas.js").read_text(encoding="utf-8")
        snippets = []
        for source, name in [(classic, "isMiniMaxH3VideoNode"), (smart, "isMiniMaxH3SmartSettings")]:
            start = source.index("function " + name + "(")
            snippets.append(source[start:source.index("\n}", start) + 2])
        start = classic.index("async function loadMiniMaxH3Status(")
        snippets.append(classic[start:classic.index("\nfunction minimaxH3ConnectionNote", start)])
        start = smart.index("async function loadSmartMiniMaxH3Status(")
        snippets.append(smart[start:smart.index("\nfunction smartMiniMaxH3ConnectionNote", start)])
        script = "\n".join(snippets) + """
const assert = require('node:assert/strict');
assert(isMiniMaxH3VideoNode({apiProvider:'my-compute',model:'minimax-h3'}));
assert(!isMiniMaxH3VideoNode({apiProvider:'my-compute',model:'other-video'}));
assert(isMiniMaxH3SmartSettings({videoProvider:'my-compute',videoModel:'minimax-h3'}));
const urls=[];
global.fetchCanvasJson=async url=>{urls.push(url);return {generation_enabled:true};};
global.fetch=async url=>{urls.push(url);return {ok:true,json:async()=>({generation_enabled:true})};};
(async()=>{
  assert((await loadMiniMaxH3Status({providerId:'my-compute'})).generationEnabled);
  assert((await loadSmartMiniMaxH3Status('my-compute')).generationEnabled);
  assert.deepEqual(urls,['/api/minimax-h3/status?provider_id=my-compute','/api/minimax-h3/status?provider_id=my-compute']);
})().catch(error=>{console.error(error);process.exitCode=1;});
"""
        result = subprocess.run(["node", "-e", script], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
