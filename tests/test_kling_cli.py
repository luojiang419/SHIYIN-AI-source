import ast
import json
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from canvas_core.kling_cli import (
    KlingCliEnvironment,
    KlingCliError,
    KlingCliService,
    parse_kling_capabilities,
    validate_kling_references,
)


def completed(payload, *, exit_code=0, stderr=""):
    return subprocess.CompletedProcess(
        args=[],
        returncode=exit_code,
        stdout=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        stderr=stderr.encode("utf-8"),
    )


class KlingCliTests(unittest.TestCase):
    def test_omni_capabilities_keep_image_video_slots_and_combined_cap(self):
        capabilities = parse_kling_capabilities({"availableModels": {"omni_ref_video": {"models": [{
            "model": "kling-video-v4_0_flash", "inputs": [
                {"name": "image_1"}, {"name": "video_1"}],
            "combinedItemCap": {"maxItems": 15},
        }]}}})
        model = capabilities["omni_ref_video"][0]
        self.assertEqual(model["combined_item_cap"]["max_items"], 15)
        self.assertTrue(capabilities["video_reference_supported"])
        self.assertEqual([spec["name"] for spec in model["inputs"]], ["image_1", "video_1"])

    def test_flash_omni_submits_nine_images_once_without_losing_duplicates(self):
        calls = []
        service = KlingCliService(KlingCliEnvironment(kling_path="kling", version="0.2.1"), runner=lambda exe, args, **kw: calls.append(args) or completed({"generationId": "omni-9"}))
        images = [f"https://example.test/{index}.png" for index in range(8)] + ["https://example.test/7.png"]
        result = service.submit(command="omni_ref_video", model={
            "model": "kling-video-v4_0_flash",
            "inputs": [{"name": f"image_{index}"} for index in range(1, 11)],
            "arguments": [{"name": "duration", "allowed_values": ["15"]}],
        }, prompt="演员A（图片9）按照分镜图1至8运动", images=images, parameters={"duration": "15"})
        self.assertEqual(result["generation_id"], "omni-9")
        self.assertEqual(len(calls), 1)
        args = calls[0]
        self.assertEqual(args[0], "omni_ref_video")
        self.assertEqual([args[index + 1] for index, value in enumerate(args) if value == "--image"], images)

    def test_single_frame_rejects_extra_images_before_any_cli_upload(self):
        calls = []
        service = KlingCliService(KlingCliEnvironment(kling_path="kling", version="0.2.1"), runner=lambda *args, **kwargs: calls.append(args))
        with self.assertRaisesRegex(KlingCliError, "最多支持 1 个图片输入，当前为 9"):
            service.submit(command="image_to_video", model={"model": "kling-video-v4_0_flash", "inputs": [{"name": "first_image", "required": True}]}, prompt="镜头", images=["local.png"] * 9, parameters={})
        self.assertEqual(calls, [])

    def test_legacy_first_tail_images_use_distinct_cli_flags(self):
        calls = []
        service = KlingCliService(KlingCliEnvironment(kling_path="kling", version="0.1.3"), runner=lambda exe, args, **kw: calls.append(args) or completed({"url": f"https://cdn.example/{args[-1]}"} if args[0] == "file_upload" else {"generationId": "tail"}), sleeper=lambda _: None)
        service.submit(command="image_to_video", model={"model": "kling-video-v3_0", "inputs": [{"name": "first_image", "required": True}, {"name": "tail_image"}]}, prompt="过渡", images=["first.png", "last.png"], parameters={})
        self.assertEqual(calls[-1][4:8], ["--image", "https://cdn.example/first.png", "--tailImage", "https://cdn.example/last.png"])

    def test_named_frame_inputs_on_new_cli_preserve_the_declared_slots(self):
        calls = []
        service = KlingCliService(KlingCliEnvironment(kling_path="kling", version="kling-cli 0.2.1"), runner=lambda exe, args, **kw: calls.append(args) or completed({"url": f"https://cdn.example/{Path(args[-1]).name}"} if args[0] == "file_upload" else {"generationId": "tail"}), sleeper=lambda _: None)
        service.submit(command="image_to_video", model={"model": "kling-video-v3_0", "inputs": [{"name": "first_image", "required": True}, {"name": "tail_image"}]}, prompt="过渡", images=["D:/my assets/first.png", "last.png"], parameters={})
        self.assertEqual(calls[:2], [["file_upload", "--quiet", "D:/my assets/first.png"], ["file_upload", "--quiet", "last.png"]])
        self.assertEqual(calls[-1][4:8], ["--input", "first_image=https://cdn.example/first.png", "--input", "tail_image=https://cdn.example/last.png"])

    def test_omni_combined_cap_counts_elements_without_dropping_assets(self):
        model = {"model": "flash", "inputs": [{"name": f"image_{i}"} for i in range(1, 11)] + [{"name": f"video_{i}"} for i in range(1, 6)], "combined_item_cap": {"max_items": 15}}
        with self.assertRaisesRegex(KlingCliError, "当前为 16"):
            validate_kling_references(model, image_count=10, video_count=5, parameters={"elements": '[{"id":"actor"}]'})

    def test_default_process_runner_builds_one_safe_command_array(self):
        service = KlingCliService(
            environment=KlingCliEnvironment(
                node_path="node.exe",
                npm_path="npm.cmd",
                kling_path="kling.cmd",
                entrypoint_path="cli.js",
                version="0.1.3",
            )
        )
        with patch(
            "canvas_core.kling_cli.subprocess.run",
            return_value=completed({"ok": True, "body": {"availableModels": {}}}),
        ) as run:
            service.capabilities()

        command = run.call_args.args[0]
        self.assertEqual(
            command,
            ["node.exe", "cli.js", "who_am_i", "--quiet"],
        )
        self.assertFalse(run.call_args.kwargs["shell"])

    def test_windows_default_runner_never_opens_a_console_window(self):
        with (
            patch("canvas_core.kling_cli.os.name", "nt"),
            patch(
                "canvas_core.kling_cli.subprocess.run",
                return_value=completed({"ok": True}),
            ) as run,
        ):
            from canvas_core.kling_cli import default_kling_process_runner

            default_kling_process_runner("node.exe", ["cli.js", "who_am_i"])

        self.assertEqual(
            run.call_args.kwargs["creationflags"] & 0x08000000,
            0x08000000,
        )

    def test_all_blocking_kling_processes_share_the_hidden_runner(self):
        import canvas_core.kling_cli as kling_cli

        tree = ast.parse(Path(kling_cli.__file__).read_text(encoding="utf-8"))
        direct_runs = [
            node
            for node in ast.walk(tree)
            if isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "subprocess"
            and node.func.attr == "run"
        ]

        self.assertEqual(
            len(direct_runs),
            1,
            "所有同步可灵 CLI 调用必须统一经过 default_kling_process_runner，避免遗漏 Windows 隐藏窗口参数。",
        )

    def test_capabilities_keep_separate_text_and_image_video_schemas(self):
        payload = {
            "ok": True,
            "body": {
                "availableModels": {
                    "text_to_video": {
                        "models": [
                            {
                                "model": "kling-text",
                                "alias": "文生视频",
                                "arguments": [
                                    {
                                        "name": "aspect_ratio",
                                        "required": False,
                                        "default": "16:9",
                                        "allowedValues": ["16:9", "9:16"],
                                    }
                                ],
                                "inputs": [],
                            }
                        ]
                    },
                    "image_to_video": {
                        "models": [
                            {
                                "model": "kling-image",
                                "alias": "图生视频",
                                "arguments": [
                                    {
                                        "name": "duration",
                                        "required": False,
                                        "default": "5",
                                        "allowed_values": ["5", "10"],
                                    }
                                ],
                                "inputs": [{"name": "first_image", "required": True}],
                            }
                        ]
                    },
                }
            },
        }

        capabilities = parse_kling_capabilities(payload)

        self.assertEqual(capabilities["text_to_video"][0]["model"], "kling-text")
        self.assertEqual(
            capabilities["image_to_video"][0]["arguments"][0]["allowed_values"],
            ["5", "10"],
        )
        self.assertTrue(capabilities["image_to_video"][0]["inputs"][0]["required"])

    def test_video_3_capabilities_normalize_stale_duration_values_to_three_through_fifteen(self):
        payload = {
            "ok": True,
            "body": {
                "availableModels": {
                    "text_to_video": {
                        "models": [
                            {
                                "model": "kling-video-v3_0_omni",
                                "arguments": [
                                    {
                                        "name": "duration",
                                        "default": "5",
                                        "allowedValues": ["5", "10"],
                                    }
                                ],
                            },
                            {
                                "model": "kling-video-v2_6",
                                "arguments": [
                                    {
                                        "name": "duration",
                                        "default": "5",
                                        "allowedValues": ["5", "10"],
                                    }
                                ],
                            },
                        ]
                    }
                }
            },
        }

        models = parse_kling_capabilities(payload)["text_to_video"]

        self.assertEqual(
            models[0]["arguments"][0]["allowed_values"],
            [str(value) for value in range(3, 16)],
        )
        self.assertEqual(models[1]["arguments"][0]["allowed_values"], ["5", "10"])

    def test_capabilities_explicitly_keep_video_reference_removed(self):
        payload = {
            "ok": True,
            "body": {
                "tool_list": [
                    {
                        "name": "element_create",
                        "description": "创建视频元素",
                        "constraints": {"duration": "3-60s", "short_side": ">=700"},
                    }
                ]
            },
        }
        capabilities = parse_kling_capabilities(payload)
        self.assertEqual(capabilities["video_elements"], [])
        self.assertFalse(capabilities["video_reference_supported"])
        self.assertIn("已移除", capabilities["video_reference_message"])

    def test_windows_environment_uses_node_entrypoint_instead_of_cmd_wrapper(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            node = root / "node.exe"
            npm = root / "npm.cmd"
            wrapper = root / "kling.cmd"
            entry = root / "node_modules" / "@klingai" / "cli-cn" / "dist" / "cli.js"
            entry.parent.mkdir(parents=True)
            for path in (node, npm, wrapper, entry):
                path.write_text("placeholder", encoding="utf-8")
            environment = KlingCliEnvironment(
                node_path=str(node),
                npm_path=str(npm),
                kling_path=str(wrapper),
                entrypoint_path=str(entry),
                version="0.1.3",
            )

            self.assertEqual(environment.executable, str(node))
            self.assertEqual(environment.argument_prefix, [str(entry)])
            self.assertFalse(environment.use_shell)

    def test_generation_uses_dynamic_parameter_whitelist_and_submits_once(self):
        calls = []
        responses = [
            completed({"ok": True, "body": {"url": "https://cdn.example/first.png"}}),
            completed(
                {
                    "ok": True,
                    "body": {
                        "generationId": "generation-1",
                        "creditsConsumed": 12,
                    },
                }
            ),
            completed(
                {
                    "ok": True,
                    "body": {
                        "status": "RUNNING",
                        "works": [],
                    },
                }
            ),
            completed(
                {
                    "ok": True,
                    "body": {
                        "status": "COMPLETED",
                        "works": [{"url": "https://cdn.example/video.mp4"}],
                    },
                }
            ),
        ]

        def runner(executable, arguments, **kwargs):
            calls.append((executable, list(arguments), kwargs))
            return responses.pop(0)

        service = KlingCliService(
            environment=KlingCliEnvironment(
                node_path="node.exe",
                npm_path="npm.cmd",
                kling_path="kling.cmd",
                entrypoint_path="cli.js",
                version="0.1.3",
            ),
            runner=runner,
            sleeper=lambda _: None,
        )
        model = {
            "model": "kling-video-v3",
            "arguments": [
                {"name": "duration", "allowed_values": ["5", "10"]},
                {"name": "enable_audio", "allowed_values": ["true", "false"]},
            ],
        }

        result = service.generate(
            command="image_to_video",
            model=model,
            prompt="让画面动起来",
            images=["G:/assets/first.png"],
            parameters={
                "duration": "10",
                "enable_audio": True,
                "private_field": "must-not-leak",
            },
            timeout_seconds=30,
        )

        self.assertEqual(calls[0][1], ["cli.js", "file_upload", "--quiet", "G:/assets/first.png"])
        submit_arguments = calls[1][1]
        self.assertEqual(sum("image_to_video" in call[1] for call in calls), 1)
        self.assertIn("--duration", submit_arguments)
        self.assertIn("10", submit_arguments)
        self.assertIn("--enable_audio", submit_arguments)
        self.assertIn("true", submit_arguments)
        self.assertNotIn("--private_field", submit_arguments)
        self.assertEqual(submit_arguments[-1], "让画面动起来")
        self.assertEqual(result["generation_id"], "generation-1")
        self.assertEqual(result["credits_consumed"], 12)
        self.assertEqual(result["url"], "https://cdn.example/video.mp4")

    def test_submission_and_query_can_be_persisted_between_processes(self):
        calls = []
        responses = [
            completed(
                {
                    "ok": True,
                    "body": {
                        "generationId": "generation-resume-1",
                        "creditsConsumed": 8,
                    },
                }
            ),
            completed(
                {
                    "ok": True,
                    "body": {
                        "status": "COMPLETED",
                        "works": [{"url": "https://cdn.example/resumed.mp4"}],
                    },
                }
            ),
        ]

        def runner(executable, arguments, **kwargs):
            calls.append(list(arguments))
            return responses.pop(0)

        service = KlingCliService(
            environment=KlingCliEnvironment(
                node_path="node.exe",
                npm_path="npm.cmd",
                kling_path="kling.cmd",
                entrypoint_path="cli.js",
                version="0.1.3",
            ),
            runner=runner,
        )
        model = {
            "model": "kling-video-v3",
            "arguments": [{"name": "duration", "allowed_values": ["5", "10"]}],
        }

        submitted = service.submit(
            command="text_to_video",
            model=model,
            prompt="可恢复任务",
            images=[],
            parameters={"duration": "5"},
        )
        queried = service.query(submitted["generation_id"])

        self.assertEqual(submitted["generation_id"], "generation-resume-1")
        self.assertEqual(submitted["credits_consumed"], 8)
        self.assertEqual(queried["status"], "completed")
        self.assertEqual(queried["url"], "https://cdn.example/resumed.mp4")
        self.assertEqual(calls[1][-2:], ["--quiet", "generation-resume-1"])

    def test_query_prefers_v3_url_without_watermark_fields(self):
        responses = [
            completed(
                {
                    "ok": True,
                    "body": {
                        "generationId": "generation-v3-camel",
                        "status": "COMPLETED",
                        "works": [
                            {
                                "contentType": "video",
                                "urlWithoutWatermark": "https://cdn.example/v3-camel.mp4",
                            }
                        ],
                    },
                }
            ),
            completed(
                {
                    "ok": True,
                    "body": {
                        "generation_id": "generation-v3-snake",
                        "status": "COMPLETED",
                        "works": [
                            {
                                "content_type": "video",
                                "url_without_watermark": "https://cdn.example/v3-snake.mp4",
                            }
                        ],
                    },
                }
            ),
        ]

        service = KlingCliService(
            environment=KlingCliEnvironment(
                node_path="node.exe",
                npm_path="npm.cmd",
                kling_path="kling.cmd",
                entrypoint_path="cli.js",
                version="0.1.3",
            ),
            runner=lambda *args, **kwargs: responses.pop(0),
        )

        camel = service.query("generation-v3-camel")
        snake = service.query("generation-v3-snake")

        self.assertEqual(camel["url"], "https://cdn.example/v3-camel.mp4")
        self.assertEqual(snake["url"], "https://cdn.example/v3-snake.mp4")

    def test_generation_rejects_value_outside_dynamic_schema_before_submission(self):
        service = KlingCliService(
            environment=KlingCliEnvironment(
                node_path="node.exe",
                npm_path="npm.cmd",
                kling_path="kling.cmd",
                entrypoint_path="cli.js",
                version="0.1.3",
            ),
            runner=lambda *args, **kwargs: self.fail("参数校验失败时不应调用 CLI"),
        )

        with self.assertRaisesRegex(KlingCliError, "duration"):
            service.generate(
                command="text_to_video",
                model={
                    "model": "kling-video-v2_6",
                    "arguments": [
                        {"name": "duration", "allowed_values": ["5", "10"]}
                    ],
                },
                prompt="测试",
                images=[],
                parameters={"duration": "8"},
            )

    def test_video_3_submission_accepts_three_through_fifteen_with_stale_schema(self):
        calls = []

        def runner(executable, arguments, **kwargs):
            calls.append(list(arguments))
            return completed(
                {"ok": True, "body": {"generationId": "generation-v3-duration"}}
            )

        service = KlingCliService(
            environment=KlingCliEnvironment(
                node_path="node.exe",
                npm_path="npm.cmd",
                kling_path="kling.cmd",
                entrypoint_path="cli.js",
                version="0.1.3",
            ),
            runner=runner,
        )

        result = service.submit(
            command="text_to_video",
            model={
                "model": "kling-video-v3_0_omni",
                "arguments": [
                    {"name": "duration", "allowed_values": ["5", "10"]}
                ],
            },
            prompt="测试六秒镜头",
            images=[],
            parameters={"duration": "6"},
        )

        self.assertEqual(result["generation_id"], "generation-v3-duration")
        self.assertIn("--duration", calls[0])
        self.assertIn("6", calls[0])

    def test_service_has_no_video_reference_runtime_surface(self):
        self.assertNotIn("skill_entrypoint_path", KlingCliEnvironment.__dataclass_fields__)
        self.assertFalse(hasattr(KlingCliService, "_submit_skill_video"))
        self.assertFalse(hasattr(KlingCliService, "_invoke_skill"))


if __name__ == "__main__":
    unittest.main()
