import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import main
from canvas_core.ccswitch_import import (
    CCSWITCH_ALLOWED_BASE_URL,
    CCSWITCH_ASSISTANT_MODEL,
    public_candidate,
    read_current_codex_candidate,
)


def create_ccswitch_database(path: Path, *, endpoint: str, api_key: str = "sk-test-secret-1234") -> None:
    connection = sqlite3.connect(path)
    connection.executescript(
        """
        CREATE TABLE providers (
            id TEXT NOT NULL,
            app_type TEXT NOT NULL,
            name TEXT NOT NULL,
            settings_config TEXT NOT NULL,
            created_at INTEGER,
            sort_index INTEGER,
            is_current BOOLEAN NOT NULL DEFAULT 0,
            PRIMARY KEY (id, app_type)
        );
        CREATE TABLE provider_endpoints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider_id TEXT NOT NULL,
            app_type TEXT NOT NULL,
            url TEXT NOT NULL
        );
        """
    )
    settings = {
        "auth": {"OPENAI_API_KEY": api_key},
        "config": (
            'model_provider = "custom"\n'
            '[model_providers.custom]\n'
            f'base_url = "{endpoint}"\n'
        ),
    }
    connection.execute(
        "INSERT INTO providers(id,app_type,name,settings_config,created_at,sort_index,is_current) VALUES(?,?,?,?,?,?,1)",
        ("provider-1", "codex", "时颖", json.dumps(settings), 1, 0),
    )
    connection.execute(
        "INSERT INTO provider_endpoints(provider_id,app_type,url) VALUES(?,?,?)",
        ("provider-1", "codex", endpoint),
    )
    connection.commit()
    connection.close()


class CcSwitchReaderTests(unittest.TestCase):
    def test_reads_current_allowed_provider_and_masks_secret(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            database = root / "cc-switch.db"
            codex_home = root / ".codex"
            codex_home.mkdir()
            (codex_home / "config.toml").write_text(
                'model_provider = "custom"\n'
                '[model_providers.custom]\n'
                f'base_url = "{CCSWITCH_ALLOWED_BASE_URL}"\n',
                encoding="utf-8",
            )
            create_ccswitch_database(database, endpoint=CCSWITCH_ALLOWED_BASE_URL)

            candidate = read_current_codex_candidate(home=root, codex_home=codex_home, database_path=database)

        self.assertIsNotNone(candidate)
        self.assertEqual(candidate["provider_name"], "时颖")
        self.assertEqual(candidate["base_url"], CCSWITCH_ALLOWED_BASE_URL)
        self.assertEqual(candidate["model"], CCSWITCH_ASSISTANT_MODEL)
        self.assertEqual(candidate["request_protocol"], "responses")
        self.assertEqual(candidate["key_preview"], "••••••••1234")
        self.assertNotIn("api_key", public_candidate(candidate))

    def test_rejects_non_shiying_proxy(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            database = root / "cc-switch.db"
            create_ccswitch_database(database, endpoint="https://untrusted.example.com")
            candidate = read_current_codex_candidate(home=root, database_path=database)
        self.assertIsNone(candidate)


class AssistantImportTests(unittest.TestCase):
    def default_provider(self):
        template = next(item for item in main.api_provider_templates() if item["id"] == "ecommerce-vision")
        return main.normalize_provider(template)

    def test_manual_assistant_configuration_is_not_empty(self):
        provider = {**self.default_provider(), "base_url": "https://manual.example.com/v1"}
        with patch.object(main, "provider_env_key_value", return_value=""), patch.object(
            main, "load_api_providers", return_value=[provider]
        ):
            self.assertFalse(main.ecommerce_assistant_config_is_empty())

    def test_import_sets_fixed_responses_configuration(self):
        provider = self.default_provider()
        saved = {}
        secret_updates = []
        candidate = {
            "api_key": "sk-test-secret-1234",
            "base_url": CCSWITCH_ALLOWED_BASE_URL,
        }

        def capture_save(providers):
            saved["providers"] = providers

        with patch.object(main, "provider_env_key_value", return_value=""), patch.object(
            main, "load_api_providers", return_value=[provider]
        ), patch.object(main, "save_api_providers", side_effect=capture_save), patch.object(
            main, "update_env_values", side_effect=lambda values: secret_updates.append(values)
        ), patch.object(main.ADMIN_DATABASE, "save_setting"), patch.object(
            main, "public_provider", side_effect=lambda value: value
        ):
            result = main.import_ccswitch_assistant_candidate(candidate)

        imported = next(item for item in saved["providers"] if item["id"] == "ecommerce-vision")
        self.assertTrue(result["imported"])
        self.assertEqual(imported["base_url"], CCSWITCH_ALLOWED_BASE_URL)
        self.assertEqual(imported["request_protocol"], "responses")
        self.assertEqual(imported["responses_endpoint"], "/v1/responses")
        self.assertEqual(imported["chat_models"], ["gpt-5.6-terra"])
        self.assertEqual(imported["model_protocols"], {"gpt-5.6-terra": "responses"})
        self.assertEqual(secret_updates, [{"API_PROVIDER_ECOMMERCE_VISION_KEY": "sk-test-secret-1234"}])


class QuickSaveOnboardingTests(unittest.TestCase):
    def test_default_manual_mode_still_needs_onboarding(self):
        with patch.object(main, "read_app_config", return_value={"quick_save_mode": "manual", "quick_save_dir": ""}), patch.object(
            main.ADMIN_DATABASE, "get_setting", return_value={}
        ):
            state = main.quick_save_onboarding_state()
        self.assertEqual(state["status"], "pending")

    def test_existing_silent_directory_skips_onboarding(self):
        with patch.object(main, "read_app_config", return_value={"quick_save_mode": "silent", "quick_save_dir": "D:/exports"}), patch.object(
            main.ADMIN_DATABASE, "get_setting", return_value={}
        ):
            state = main.quick_save_onboarding_state()
        self.assertEqual(state["status"], "configured")

    def test_manual_choice_is_saved_and_marked_complete(self):
        saved_markers = []
        with patch.object(main, "require_local_admin"), patch.object(
            main, "save_app_settings", return_value={"quick_save_mode": "manual", "quick_save_dir": ""}
        ), patch.object(
            main.ADMIN_DATABASE, "save_setting", side_effect=lambda key, value: saved_markers.append((key, value))
        ):
            result = main.save_quick_save_onboarding(main.QuickSaveOnboardingRequest(mode="manual"), object())
        self.assertEqual(result, {"status": "configured", "mode": "manual", "directory": ""})
        self.assertEqual(saved_markers[0][0], main.QUICK_SAVE_ONBOARDING_SETTING)
        self.assertTrue(saved_markers[0][1]["completed"])


class StartupOnboardingSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = Path("static/index.html").read_text(encoding="utf-8")

    def test_three_step_glass_onboarding_contract(self):
        self.assertIn('id="startupImagePage"', self.source)
        self.assertIn('id="startupAssistantPage"', self.source)
        self.assertIn('id="startupSavePage"', self.source)
        self.assertIn("selectStartupSaveMode('silent')", self.source)
        self.assertIn("selectStartupSaveMode('manual')", self.source)
        self.assertIn("backdrop-filter:blur(30px) saturate(1.24)", self.source)
        self.assertIn("prefers-reduced-motion:reduce", self.source)

    def test_onboarding_calls_detection_and_confirm_endpoints(self):
        self.assertIn("fetch('/api/onboarding/ai-assistant'", self.source)
        self.assertIn("fetch('/api/onboarding/ai-assistant/import-ccswitch'", self.source)
        self.assertIn("fetch('/api/onboarding/save-mode'", self.source)
        self.assertIn("fetch('/api/app-settings/select-quick-save-directory'", self.source)
        self.assertIn("await ensureShiyingApiKeyOnboarding();", self.source)


if __name__ == "__main__":
    unittest.main()
