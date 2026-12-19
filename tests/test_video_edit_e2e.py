from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

import pytest

from canvas_core.video_clip import resolve_video_clip_tools


ROOT = Path(__file__).resolve().parent.parent


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _make_mp4(ffmpeg: str, path: Path, color: str, duration: float, with_audio: bool) -> Path:
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", f"color=c={color}:s=320x180:d={duration}:r=24",
    ]
    if with_audio:
        cmd.extend(["-f", "lavfi", "-i", f"sine=frequency=440:duration={duration}"])
        cmd.extend(["-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "96k"])
    else:
        cmd.extend(["-map", "0:v:0", "-an"])
    cmd.extend(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(path)])
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    assert res.returncode == 0, res.stderr
    return path


def test_video_edit_node_and_nle_studio_e2e(tmp_path: Path):
    tools = resolve_video_clip_tools()
    if not tools.ready:
        pytest.skip("FFmpeg/FFprobe not available")

    from playwright.sync_api import sync_playwright

    v1 = _make_mp4(tools.ffmpeg, tmp_path / "shot_a.mp4", "red", 1.5, True)
    v2 = _make_mp4(tools.ffmpeg, tmp_path / "shot_b.mp4", "green", 1.2, False)

    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env["CANVAS_DATA_DIR"] = str(data_dir)
    env["SHIYIN_HOST"] = "127.0.0.1"
    env["SHIYIN_PORT"] = str(port)

    log_file = open(tmp_path / "server.log", "wb")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", str(port)],
        cwd=str(ROOT),
        env=env,
        stdout=log_file,
        stderr=log_file,
    )
    try:
        # Wait for server to come up
        deadline = time.time() + 25
        ready = False
        while time.time() < deadline:
            if proc.poll() is not None:
                log_file.flush()
                pytest.fail(f"Server exited early: {(tmp_path / 'server.log').read_text(encoding='utf-8', errors='replace')}")
            try:
                with urlopen(f"{base_url}/api/health", timeout=1) as resp:
                    if resp.status == 200:
                        ready = True
                        break
            except Exception:
                time.sleep(0.3)
        assert ready, "Backend server did not become ready in time"

        page_errors: list[str] = []
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            # Register a fresh account and create a canvas via API inside browser context
            page.goto(base_url, wait_until="domcontentloaded")
            setup_info = page.evaluate(
                """async () => {
                    const reg = await fetch('/api/account/register', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({account: 'e2evideoedit', password: 'Password123!'})
                    });
                    if (!reg.ok) {
                        const login = await fetch('/api/account/login', {
                            method: 'POST',
                            headers: {'Content-Type': 'application/json'},
                            body: JSON.stringify({account: 'e2evideoedit', password: 'Password123!'})
                        });
                        if (!login.ok) throw new Error('auth failed: ' + login.status + ' ' + await login.text());
                    }
                    const created = await fetch('/api/canvases', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({name: 'VideoEditE2E'})
                    });
                    if (!created.ok) throw new Error('create canvas failed: ' + created.status + ' ' + await created.text());
                    const data = await created.json();
                    const cid = data?.id || data?.canvas?.id || '';
                    if (!cid) throw new Error('missing canvas id: ' + JSON.stringify(data));
                    return { canvasId: cid };
                }"""
            )
            canvas_id = setup_info["canvasId"]

            # Upload both MP4s using multipart form data via APIRequestContext
            up1 = context.request.post(f"{base_url}/api/ai/upload", multipart={"files": v1})
            assert up1.ok, f"upload v1 failed: {up1.status} {up1.text()}"
            j1 = up1.json()
            url1 = j1["files"][0]["url"] if "files" in j1 else j1["url"]

            up2 = context.request.post(f"{base_url}/api/ai/upload", multipart={"files": v2})
            assert up2.ok, f"upload v2 failed: {up2.status} {up2.text()}"
            j2 = up2.json()
            url2 = j2["files"][0]["url"] if "files" in j2 else j2["url"]

            # Open the canvas page (don't use networkidle due to background polling/SSE)
            page.goto(f"{base_url}/static/canvas.html?id={canvas_id}", wait_until="domcontentloaded")
            page.wait_for_function("() => typeof window.menuAdd === 'function' && window.CanvasVideoEditNode && window.CanvasVideoEditorModal && typeof canvas === 'object' && Boolean(canvas?.id)", timeout=15000)

            # Create two uploaded video nodes and one videoEdit node, connect them in order
            node_id = page.evaluate(
                """([u1, u2]) => {
                    const n1 = addNode({id: uid('img'), type: 'image', x: 80, y: 120, w: 280, url: u1, name: 'shot_a.mp4', mediaType: 'video'});
                    const n2 = addNode({id: uid('img'), type: 'image', x: 80, y: 380, w: 280, url: u2, name: 'shot_b.mp4', mediaType: 'video'});
                    const edit = menuAdd('videoEdit');
                    edit.x = 460; edit.y = 180;
                    if (!canConnect(n1.id, edit.id)) throw new Error('canConnect failed for n1 -> edit');
                    if (!canConnect(n2.id, edit.id)) throw new Error('canConnect failed for n2 -> edit');
                    connections.push({id: uid('c'), from: n1.id, to: edit.id});
                    connections.push({id: uid('c'), from: n2.id, to: edit.id});
                    if (typeof view === 'object' && view) { view.x = 0; view.y = 0; view.scale = 1; }
                    render();
                    if (typeof fitAll === 'function') fitAll();
                    return edit.id;
                }""",
                [url1, url2],
            )

            # Verify node card shows 2 connected videos in order
            node_el = page.locator(f'.node[data-id="{node_id}"]')
            node_el.wait_for(state="visible", timeout=5000)
            assert node_el.locator(".video-edit-input-card").count() == 2

            # 1) Test Quick Concat Output directly from node operation panel
            node_el.locator("[data-video-edit-run]").evaluate("el => el.click()")
            node_el.locator(".video-edit-output-video").wait_for(state="attached", timeout=20000)
            quick_url = page.evaluate(f"() => nodes.find(n => n.id === '{node_id}')?.outputUrl || ''")
            assert quick_url.endswith(".mp4"), f"Expected mp4 output, got {quick_url}"

            # 2) Open Full-Screen NLE Studio
            node_el.locator("[data-video-edit-open]").evaluate("el => el.click()")
            overlay = page.locator(".nle-overlay")
            overlay.wait_for(state="visible", timeout=5000)

            # Verify Media Pool has 2 linked assets and Timeline auto-tiled 2 clips
            assert overlay.locator(".nle-media-item").count() == 2
            assert overlay.locator(".nle-clip").count() == 2

            # Verify A1 linked audio track displays waveform for video clip with audio
            overlay.locator("[data-nle-audio-linked] .nle-audio-clip").first.wait_for(state="visible", timeout=5000)
            assert overlay.locator("[data-nle-audio-linked] canvas.nle-waveform-canvas").count() >= 1

            # Generate a real FLAC audio file and register in-place (zero copy) via API, verify waveform endpoint
            flac_path = tmp_path / "bgm.flac"
            subprocess.run(
                [tools.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=520:duration=1.4", "-c:a", "flac", str(flac_path)],
                check=True,
                capture_output=True,
            )
            reg_res = context.request.post(
                f"{base_url}/api/canvas-tools/video-edit/register-local-files",
                data={"paths": [str(flac_path)]},
            )
            assert reg_res.ok, f"register-local-files failed: {reg_res.status} {reg_res.text()}"
            reg_items = reg_res.json()["items"]
            assert len(reg_items) == 1 and reg_items[0]["ok"] and reg_items[0]["in_place"] is True
            assert reg_items[0]["media_kind"] == "audio" and reg_items[0]["audio_codec"] == "flac"

            wf_res = context.request.get(f"{base_url}/api/canvas-tools/video-edit/waveform?url={reg_items[0]['url']}&buckets=64")
            assert wf_res.ok and wf_res.json()["has_audio"] is True and len(wf_res.json()["peaks"]) == 64

            # Add first media pool item again via '+' button -> 3 clips
            overlay.locator("[data-pool-add='0']").click()
            assert overlay.locator(".nle-clip").count() == 3

            # Delete selected clip (3rd clip) -> back to 2 clips
            overlay.locator("[data-nle-delete]").click()
            assert overlay.locator(".nle-clip").count() == 2

            # Undo -> back to 3 clips
            overlay.locator("[data-nle-undo]").click()
            assert overlay.locator(".nle-clip").count() == 3

            # Export customized 3-clip timeline to canvas
            overlay.locator("[data-nle-export]").click()
            overlay.wait_for(state="hidden", timeout=25000)

            final_meta = page.evaluate(
                f"() => {{ const n = nodes.find(x => x.id === '{node_id}'); return {{ url: n.outputUrl, clipCount: n.outputMeta?.clipCount, custom: n.videoEditCustomTimeline }}; }}"
            )
            assert final_meta["url"].endswith(".mp4")
            assert final_meta["url"] != quick_url
            assert final_meta["clipCount"] == 3
            assert final_meta["custom"] is True

            # Verify output MP4 is actually served and downloadable
            dl = context.request.get(f"{base_url}{final_meta['url']}")
            assert dl.ok and len(dl.body()) > 1000

            browser.close()
        assert not page_errors, f"Unexpected page errors: {page_errors}"
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        log_file.close()
