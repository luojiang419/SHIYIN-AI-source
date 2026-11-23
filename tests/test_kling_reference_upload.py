"""参考预上传必须能恢复限流，同时不重试收费的生成提交。"""
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from canvas_core.kling_cli import KlingCliEnvironment, KlingCliError, KlingCliService
from tests.test_kling_cli import completed


BUSY = "Kling MCP is handling too many requests right now. Please slow down and retry shortly."


def service(runner, sleeper=lambda _: None):
    return KlingCliService(KlingCliEnvironment(kling_path="kling", version="0.2.1"),
                           runner=runner, sleeper=sleeper)


def submit(client, images, **kwargs):
    return client.submit(command="omni_ref_video", model={"model": "kling-video-v4_0_flash"},
                         prompt="按图片编号运动", images=images, parameters={}, **kwargs)


@pytest.mark.parametrize("exit_code", [0, 1])
@pytest.mark.parametrize("failure", [
    {"ok": False, "status": 400, "body": BUSY},
    {"ok": False, "status": 429, "body": "temporarily busy"},
])
def test_only_failed_upload_retries_then_six_images_submit_once(failure, exit_code):
    calls, sleeps = [], []
    failed = False

    def run(exe, args, **kw):
        nonlocal failed
        calls.append(list(args))
        if args[0] == "file_upload":
            if args[-1] == "图2.png" and not failed:
                failed = True
                return completed(failure, exit_code=exit_code)
            return completed({"ok": True, "body": {"fileUrl": f"https://cdn.example/{args[-1]}"}})
        return completed({"generationId": "six-images"})

    result = submit(service(run, sleeps.append), [f"图{i}.png" for i in range(1, 7)])
    assert result["generation_id"] == "six-images"
    assert [args[-1] for args in calls[:-1]] == ["图1.png", "图2.png", "图2.png", "图3.png", "图4.png", "图5.png", "图6.png"]
    assert sleeps == [1, 2, 1, 1, 1, 1, 1]
    assert calls[-1][0] == "omni_ref_video"
    assert calls[-1][4:-1:2] == ["--image"] * 6
    assert calls[-1][5:-1:2] == [f"https://cdn.example/图{i}.png" for i in range(1, 7)]
    assert len([args for args in calls if args[0] == "omni_ref_video"]) == 1


def test_nine_image_slots_keep_duplicates_and_remote_urls_with_mixed_media():
    calls = []
    urls = {}

    def run(exe, args, **kw):
        calls.append(list(args))
        if args[0] == "file_upload":
            urls[args[-1]] = f"https://cdn.example/{len(urls)}"
            return completed({"body": {"result": [{"resource_url": urls[args[-1]]}]}})
        return completed({"generationId": "nine-images"})

    local = [f"D:/my assets/ref_{i}.png" for i in range(7)]
    images = local + ["https://remote.example/ref.png", local[-1]]
    submit(service(run), images, videos=["clip.mp4"], audios=["voice.mp3"])
    assert [args[-1] for args in calls[:-1]] == local + ["clip.mp4", "voice.mp3"]
    args = calls[-1]
    assert args[4:-1:2] == ["--image"] * 9 + ["--video", "--audio"]
    assert args[5:-1:2] == [urls.get(path, path) for path in images + ["clip.mp4", "voice.mp3"]]


def test_rate_limit_exhaustion_never_submits_generation():
    calls, sleeps = [], []
    def run(exe, args, **kw):
        calls.append(list(args))
        return completed({"ok": False, "status": 400, "body": BUSY}, exit_code=1)
    with pytest.raises(KlingCliError, match="自动重试已耗尽.*生成任务尚未提交") as failure:
        submit(service(run, sleeps.append), ["ref.png"])
    assert len(calls) == 5
    assert all(args[0] == "file_upload" for args in calls)
    assert sleeps == [2, 4, 8, 16]
    assert BUSY in failure.value.raw_output


@pytest.mark.parametrize("response", [
    completed({"ok": False, "status": 401, "body": "login required"}, exit_code=1),
    completed({"ok": False, "status": 400, "body": "unsupported image format"}),
    completed({}, exit_code=1, stderr="ENOENT: no such file"),
    completed({"ok": True, "body": {"url": "file:///local-only.png"}}),
])
def test_non_rate_limit_upload_errors_fail_without_retry_or_submission(response):
    calls, sleeps = [], []
    def run(exe, args, **kw):
        calls.append(list(args))
        return response
    with pytest.raises(KlingCliError):
        submit(service(run, sleeps.append), ["ref.png"])
    assert calls == [["file_upload", "--quiet", "ref.png"]]
    assert sleeps == []


def test_upload_timeout_does_not_submit_or_retry():
    calls = []
    def run(exe, args, **kw):
        calls.append(list(args))
        raise subprocess.TimeoutExpired(args, kw["timeout"])
    with pytest.raises(KlingCliError, match="超时"):
        submit(service(run), ["ref.png"])
    assert len(calls) == 1


def test_generation_rate_limit_is_not_retried_after_upload():
    calls = []
    def run(exe, args, **kw):
        calls.append(list(args))
        if args[0] == "file_upload":
            return completed({"url": "https://cdn.example/ref.png"})
        return completed({"ok": False, "status": 429, "body": BUSY}, exit_code=1)
    with pytest.raises(KlingCliError, match="too many requests"):
        submit(service(run), ["ref.png"])
    assert [args[0] for args in calls] == ["file_upload", "omni_ref_video"]


def test_invalid_parameters_are_rejected_before_local_upload():
    def run(*args, **kwargs):
        pytest.fail("参数无效时不应上传或生成")
    with pytest.raises(KlingCliError, match="duration"):
        service(run).submit(command="omni_ref_video", model={"model": "kling-video-v4_0_flash",
            "arguments": [{"name": "duration", "allowed_values": ["5"]}]},
            prompt="测试", images=["ref.png"], parameters={"duration": 30})


def test_services_share_upload_lock_including_cooldown():
    barrier = threading.Barrier(3)
    first_entered, release, second_entered = threading.Event(), threading.Event(), threading.Event()
    order = []

    def run(exe, args, **kw):
        if args[0] != "file_upload":
            return completed({"generationId": args[-1]})
        order.append("upload")
        if len(order) == 1:
            first_entered.set()
            assert release.wait(5)
        else:
            second_entered.set()
        return completed({"url": "https://cdn.example/ref.png"})

    def start(index):
        barrier.wait(5)
        return submit(service(run, lambda _: order.append("cooldown")), [f"{index}.png"])

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(start, i) for i in range(2)]
        barrier.wait(5)
        try:
            assert first_entered.wait(5)
            assert not second_entered.wait(0.05)
        finally:
            release.set()
        for future in futures:
            future.result(timeout=5)
    assert order == ["upload", "cooldown", "upload", "cooldown"]
