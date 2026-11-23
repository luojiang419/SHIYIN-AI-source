import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from canvas_core.app_config import read_app_config, update_app_settings, update_close_behavior
from canvas_core.generated_output import export_generated_files


class AppConfigTests(unittest.TestCase):
    def test_missing_config_asks_for_close_behavior_first(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = read_app_config(Path(tmp))
            self.assertEqual(settings["close_behavior"], "ask_on_close")
            self.assertEqual(settings["generated_output_dir"], "")
            self.assertEqual(settings["batch_outfit_output_dir"], "")
            self.assertEqual(settings["quick_save_mode"], "manual")
            self.assertEqual(settings["quick_save_dir"], "")
            self.assertEqual(settings["topaz_video_install_dir"], "")
            self.assertEqual(settings["depth_map_mode"], "professional")
            self.assertEqual(settings["depth_model_preference"], "auto")
            self.assertEqual(settings["depth_map_controls"]["contrast"], 100)
            self.assertEqual(settings["shortcut_bindings"], {})

    def test_existing_depth_settings_migrate_once_preserving_other_values(self):
        for mode in (None, "person", "professional"):
            for preference in ("auto", "lite", "quality"):
                with self.subTest(mode=mode, preference=preference), tempfile.TemporaryDirectory() as tmp:
                    path = Path(tmp) / "config" / "app.json"
                    path.parent.mkdir()
                    original = {"depth_model_preference": preference, "host": "127.0.0.1",
                                "depth_map_controls": {"contrast": 135}, "custom_setting": [1, 2]}
                    if mode is not None:
                        original["depth_map_mode"] = mode
                    path.write_text(json.dumps(original), encoding="utf-8")
                    migrated = read_app_config(tmp)
                    self.assertEqual(migrated["depth_map_mode"], "professional")
                    self.assertEqual(migrated["depth_model_preference"], preference)
                    stored = json.loads(path.read_text(encoding="utf-8"))
                    for key in ("host", "depth_map_controls", "custom_setting", "depth_model_preference"):
                        self.assertEqual(stored[key], original[key])
                    before = path.read_bytes()
                    read_app_config(tmp)
                    self.assertEqual(path.read_bytes(), before)
                    update_app_settings(tmp, depth_map_mode="person", depth_model_preference="lite")
                    reread = read_app_config(tmp)
                    self.assertEqual(reread["depth_map_mode"], "person")
                    self.assertEqual(reread["depth_model_preference"], "lite")

    def test_close_behavior_update_preserves_runtime_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            config_path = data_root / "config" / "app.json"
            config_path.parent.mkdir(parents=True)
            config_path.write_text(json.dumps({"host": "127.0.0.1", "port": 3456}), encoding="utf-8")
            saved = update_close_behavior(data_root, "exit")
            self.assertEqual(saved["close_behavior"], "exit")
            self.assertEqual(saved["host"], "127.0.0.1")
            self.assertEqual(saved["port"], 3456)
            self.assertEqual(json.loads(config_path.read_text(encoding="utf-8")), saved)

    def test_close_behavior_can_be_saved_as_tray_after_first_prompt(self):
        with tempfile.TemporaryDirectory() as tmp:
            saved = update_close_behavior(Path(tmp), "minimize_to_tray")
            self.assertEqual(saved["close_behavior"], "minimize_to_tray")

    def test_invalid_close_behavior_is_rejected_without_modifying_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            config_path = data_root / "config" / "app.json"
            config_path.parent.mkdir(parents=True)
            config_path.write_text('{"close_behavior":"exit"}\n', encoding="utf-8")
            before = config_path.read_bytes()
            with self.assertRaises(ValueError):
                update_close_behavior(data_root, "ask")
            self.assertEqual(config_path.read_bytes(), before)

    def test_generated_output_directory_update_preserves_close_behavior(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            custom = data_root / "用户图片"
            saved = update_app_settings(data_root, close_behavior="exit", generated_output_dir=str(custom))
            self.assertEqual(saved["close_behavior"], "exit")
            self.assertEqual(saved["generated_output_dir"], str(custom))
            reset = update_app_settings(data_root, generated_output_dir="")
            self.assertEqual(reset["close_behavior"], "exit")
            self.assertEqual(reset["generated_output_dir"], "")

    def test_generated_output_directory_rejects_relative_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                update_app_settings(Path(tmp), generated_output_dir="relative/output")

    def test_batch_outfit_output_directory_is_persisted_and_rejects_relative_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            destination = data_root / "批量换款"
            saved = update_app_settings(data_root, batch_outfit_output_dir=str(destination))
            self.assertEqual(saved["batch_outfit_output_dir"], str(destination))
            self.assertEqual(read_app_config(data_root)["batch_outfit_output_dir"], str(destination))
            with self.assertRaisesRegex(ValueError, "绝对路径"):
                update_app_settings(data_root, batch_outfit_output_dir="relative/batch")

    def test_shortcut_bindings_are_persisted_and_can_disable_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            saved = update_app_settings(
                Path(tmp),
                shortcut_bindings={"canvas.undo": "Alt+Z", "canvas.toggleAssets": ""},
            )
            self.assertEqual(saved["shortcut_bindings"]["canvas.undo"], "Alt+Z")
            self.assertEqual(saved["shortcut_bindings"]["canvas.toggleAssets"], "")
            self.assertEqual(read_app_config(Path(tmp))["shortcut_bindings"], saved["shortcut_bindings"])

    def test_quick_save_requires_absolute_directory_before_silent_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            with self.assertRaisesRegex(ValueError, "必须选择"):
                update_app_settings(data_root, quick_save_mode="silent")
            with self.assertRaisesRegex(ValueError, "绝对路径"):
                update_app_settings(data_root, quick_save_dir="relative/downloads")

            destination = data_root / "快捷保存"
            saved = update_app_settings(
                data_root,
                quick_save_mode="silent",
                quick_save_dir=str(destination),
            )
            self.assertEqual(saved["quick_save_mode"], "silent")
            self.assertEqual(saved["quick_save_dir"], str(destination))
            manual = update_app_settings(data_root, quick_save_mode="manual")
            self.assertEqual(manual["quick_save_mode"], "manual")
            self.assertEqual(manual["quick_save_dir"], str(destination))

    def test_corrupt_silent_mode_without_directory_falls_back_to_manual(self):
        with tempfile.TemporaryDirectory() as tmp:
            config_path = Path(tmp) / "config" / "app.json"
            config_path.parent.mkdir(parents=True)
            config_path.write_text('{"quick_save_mode":"silent","quick_save_dir":""}', encoding="utf-8")
            self.assertEqual(read_app_config(Path(tmp))["quick_save_mode"], "manual")

    def test_shortcut_bindings_reject_invalid_action_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError, "动作标识"):
                update_app_settings(Path(tmp), shortcut_bindings={"bad action": "Ctrl+K"})

    def test_topaz_install_directory_can_be_saved_and_reset(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            install_dir = data_root / "Topaz Video AI"
            saved = update_app_settings(data_root, topaz_video_install_dir=str(install_dir))
            self.assertEqual(saved["topaz_video_install_dir"], str(install_dir))
            reset = update_app_settings(data_root, topaz_video_install_dir="")
            self.assertEqual(reset["topaz_video_install_dir"], "")

    def test_topaz_install_directory_rejects_relative_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                update_app_settings(Path(tmp), topaz_video_install_dir="relative/topaz")

    def test_depth_map_mode_and_controls_are_validated_and_persisted(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            saved = update_app_settings(
                data_root,
                depth_map_mode="professional",
                depth_map_controls={
                    "farPoint": 12,
                    "nearPoint": 88,
                    "midtone": -14,
                    "contrast": 185,
                    "brightness": -4,
                    "smooth": 12,
                    "invert": True,
                },
            )
            self.assertEqual(saved["depth_map_mode"], "professional")
            self.assertEqual(saved["depth_map_controls"]["contrast"], 185)
            self.assertTrue(read_app_config(data_root)["depth_map_controls"]["invert"])
            with self.assertRaisesRegex(ValueError, "person 或 professional"):
                update_app_settings(data_root, depth_map_mode="scene")
            with self.assertRaisesRegex(ValueError, "必须是数字"):
                update_app_settings(data_root, depth_map_controls={"contrast": "high"})

    def test_depth_model_preference_is_persisted_and_validated(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            self.assertEqual(update_app_settings(data_root, depth_model_preference="lite")["depth_model_preference"], "lite")
            self.assertEqual(read_app_config(data_root)["depth_model_preference"], "lite")
            self.assertEqual(update_app_settings(data_root, depth_model_preference="quality")["depth_model_preference"], "quality")
            self.assertEqual(update_app_settings(data_root, depth_model_preference="auto")["depth_model_preference"], "auto")
            with self.assertRaisesRegex(ValueError, "auto、quality 或 lite"):
                update_app_settings(data_root, depth_model_preference="fast")

    def test_person_depth_lan_settings_are_persisted_and_validated(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            saved = update_app_settings(
                data_root,
                person_depth_lan_server_enabled=True,
                person_depth_lan_host="192.168.0.24",
                person_depth_lan_port=3011,
                person_depth_lan_source="http://192.168.0.24:3011/",
            )
            self.assertTrue(saved["person_depth_lan_server_enabled"])
            self.assertEqual(saved["person_depth_lan_source"], "http://192.168.0.24:3011")
            self.assertEqual(read_app_config(data_root)["person_depth_lan_port"], 3011)
            (data_root / "config" / "update.json").write_text(json.dumps({
                "lanUpdateEnabled": True, "lanUpdateUrl": "http://192.168.1.50:3011"
            }), encoding="utf-8")
            self.assertEqual(read_app_config(data_root)["person_depth_lan_source"], "http://192.168.1.50:3011")
            update_app_settings(data_root, person_depth_lan_source="http://192.168.1.60:3011")
            self.assertEqual(read_app_config(data_root)["person_depth_lan_source"], "http://192.168.1.60:3011")
            with self.assertRaisesRegex(ValueError, "1024"):
                update_app_settings(data_root, person_depth_lan_port=80)
            with self.assertRaisesRegex(ValueError, "http://"):
                update_app_settings(data_root, person_depth_lan_source="https://192.168.0.24:3011")

    def test_empty_legacy_lan_source_uses_distribution_center(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_root = Path(tmp)
            config_dir = data_root / "config"
            config_dir.mkdir()
            (config_dir / "update.json").write_text(json.dumps({
                "lanUpdateEnabled": True, "lanUpdateUrl": "http://192.168.1.50:3011"
            }), encoding="utf-8")
            saved = update_app_settings(data_root, person_depth_lan_source="")
            self.assertEqual(saved["person_depth_lan_source"], "http://192.168.1.50:3011")
            self.assertEqual(read_app_config(data_root)["person_depth_lan_source"], "http://192.168.1.50:3011")
            (config_dir / "update.json").write_text(json.dumps({
                "lanUpdateEnabled": True, "lanUpdateUrl": "http://192.168.1.51:3011"
            }), encoding="utf-8")
            self.assertEqual(json.loads((config_dir / "app.json").read_text(encoding="utf-8"))["person_depth_lan_source"], "")
            self.assertEqual(read_app_config(data_root)["person_depth_lan_source"], "http://192.168.1.51:3011")
            (config_dir / "update.json").write_text(json.dumps({"lanUpdateEnabled": False}), encoding="utf-8")
            self.assertEqual(read_app_config(data_root)["person_depth_lan_source"], "")

    def test_generated_files_use_persistent_sequence_and_date(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source_a = root / "a.png"
            source_b = root / "b.webp"
            source_a.write_bytes(b"A")
            source_b.write_bytes(b"B")
            output = root / "output"
            output.mkdir()
            (output / "SHIYIN-000004-20260722.png").write_bytes(b"old")
            exported = export_generated_files(
                [source_a, source_b],
                output,
                generated_at=datetime(2026, 7, 23, 10, 30),
            )
            self.assertEqual([item["name"] for item in exported], [
                "SHIYIN-000005-20260723.png",
                "SHIYIN-000006-20260723.webp",
            ])
            self.assertEqual((output / exported[0]["name"]).read_bytes(), b"A")
            self.assertEqual((output / exported[1]["name"]).read_bytes(), b"B")


if __name__ == "__main__":
    unittest.main()
