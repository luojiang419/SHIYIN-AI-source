import json
import os
import asyncio
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch, AsyncMock

import httpx

import main
from canvas_core import ccswitch_import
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
    def add_provider(self, database, *, provider_id="other", endpoint=CCSWITCH_ALLOWED_BASE_URL,
                     api_key="sk-other-5678", current=0):
        settings = {
            "auth": {"OPENAI_API_KEY": api_key},
            "config": f'openai_base_url = "{endpoint}"\n',
        }
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(
                "INSERT INTO providers(id,app_type,name,settings_config,is_current) VALUES(?,?,?,?,?)",
                (provider_id, "codex", provider_id, json.dumps(settings), current),
            )

    def test_offline_database_finds_target_when_another_provider_is_current(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            database = root / ".cc-switch" / "cc-switch.db"
            database.parent.mkdir()
            create_ccswitch_database(database, endpoint="https://other.example.com", api_key="sk-wrong-0000")
            self.add_provider(database)
            before = database.read_bytes()
            with patch.dict(os.environ, {"USERPROFILE": str(root)}):
                candidate = read_current_codex_candidate()
            self.assertEqual(database.read_bytes(), before)
            self.assertFalse((root / ".codex").exists())
        self.assertEqual(candidate["provider_id"], "other")
        self.assertEqual(candidate["api_key"], "sk-other-5678")

    def test_finds_target_without_any_current_provider_or_endpoint_table(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "cc-switch.db"
            create_ccswitch_database(database, endpoint=CCSWITCH_ALLOWED_BASE_URL + "/v1/")
            with closing(sqlite3.connect(database)) as connection, connection:
                connection.execute("UPDATE providers SET is_current = 0")
                connection.execute("DROP TABLE provider_endpoints")
            candidate = read_current_codex_candidate(database_path=database)
        self.assertEqual(candidate["base_url"], CCSWITCH_ALLOWED_BASE_URL)

    def test_live_codex_url_cannot_authorize_unrelated_provider_key(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            database = root / "cc-switch.db"
            create_ccswitch_database(database, endpoint="https://other.example.com")
            (root / "config.toml").write_text(
                f'openai_base_url = "{CCSWITCH_ALLOWED_BASE_URL}"\n', encoding="utf-8")
            candidate = read_current_codex_candidate(codex_home=root, database_path=database)
        self.assertIsNone(candidate)

    def test_local_proxy_live_url_does_not_hide_saved_target(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            database = root / "cc-switch.db"
            create_ccswitch_database(database, endpoint=CCSWITCH_ALLOWED_BASE_URL)
            (root / "config.toml").write_text(
                'openai_base_url = "http://127.0.0.1:15721/v1"\n', encoding="utf-8")
            candidate = read_current_codex_candidate(codex_home=root, database_path=database)
        self.assertEqual(candidate["base_url"], CCSWITCH_ALLOWED_BASE_URL)

    def test_current_matching_provider_takes_priority(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "cc-switch.db"
            create_ccswitch_database(database, endpoint=CCSWITCH_ALLOWED_BASE_URL)
            self.add_provider(database)
            candidate = read_current_codex_candidate(database_path=database)
        self.assertEqual(candidate["provider_id"], "provider-1")

    def test_bad_or_empty_current_settings_do_not_hide_valid_saved_target(self):
        for settings in ("{", "[]", json.dumps({"auth": {"OPENAI_API_KEY": ""}})):
            with self.subTest(settings=settings), tempfile.TemporaryDirectory() as folder:
                database = Path(folder) / "cc-switch.db"
                create_ccswitch_database(database, endpoint=CCSWITCH_ALLOWED_BASE_URL)
                self.add_provider(database)
                with closing(sqlite3.connect(database)) as connection, connection:
                    connection.execute("UPDATE providers SET settings_config=? WHERE id='provider-1'", (settings,))
                candidate = read_current_codex_candidate(database_path=database)
                self.assertEqual(candidate["provider_id"], "other")

    def test_explicit_other_url_cannot_be_overridden_by_historical_endpoint(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "cc-switch.db"
            create_ccswitch_database(database, endpoint="https://other.example.com")
            with closing(sqlite3.connect(database)) as connection, connection:
                connection.execute("UPDATE provider_endpoints SET url=?", (CCSWITCH_ALLOWED_BASE_URL,))
            self.assertIsNone(read_current_codex_candidate(database_path=database))

    def test_endpoint_fallback_stays_with_its_provider(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "cc-switch.db"
            create_ccswitch_database(database, endpoint=CCSWITCH_ALLOWED_BASE_URL)
            with closing(sqlite3.connect(database)) as connection, connection:
                connection.execute("UPDATE providers SET settings_config=?", (
                    json.dumps({"auth": {"OPENAI_API_KEY": "sk-endpoint-9999"}}),))
                connection.execute("INSERT INTO provider_endpoints(provider_id,app_type,url) VALUES(?,?,?)",
                                   ("provider-1", "codex", "https://other.example.com"))
            candidate = read_current_codex_candidate(database_path=database)
        self.assertEqual(candidate["api_key"], "sk-endpoint-9999")

    def test_missing_or_invalid_database_is_optional(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "cc-switch.db"
            self.assertIsNone(read_current_codex_candidate(database_path=database))
            database.write_bytes(b"invalid database")
            self.assertIsNone(read_current_codex_candidate(database_path=database))

    def test_rejects_malformed_or_nondefault_port_urls(self):
        for endpoint in ("https://[", CCSWITCH_ALLOWED_BASE_URL + ":8443", CCSWITCH_ALLOWED_BASE_URL + ".evil.com"):
            with self.subTest(endpoint=endpoint), tempfile.TemporaryDirectory() as folder:
                database = Path(folder) / "cc-switch.db"
                create_ccswitch_database(database, endpoint=endpoint)
                self.assertIsNone(read_current_codex_candidate(database_path=database))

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


class CandidateValidationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        ccswitch_import._verified_candidate = ("", 0)
        self.candidate = {"base_url": CCSWITCH_ALLOWED_BASE_URL, "api_key": "sk-local-fixture-1234"}
        self.client = AsyncMock()
        self.client.__aenter__.return_value = self.client
        self.patcher = patch("canvas_core.api_network.AsyncClient", return_value=self.client)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.addCleanup(setattr, ccswitch_import, "_verified_candidate", ("", 0))

    def response(self, status=200, payload=None):
        if payload is None:
            payload = {"status": "completed", "output": [{"type": "message", "content": [
                {"type": "output_text", "text": "OK"}]}]}
        self.client.post.return_value = httpx.Response(status, json=payload)

    async def test_minimal_model_request_and_success_reused_on_confirm(self):
        self.response()
        first = await ccswitch_import.validate_codex_candidate(self.candidate)
        second = await ccswitch_import.validate_codex_candidate(self.candidate)
        self.assertTrue(first["ok"] and second["ok"])
        self.client.post.assert_awaited_once()
        args, kwargs = self.client.post.call_args
        self.assertEqual(args[0], CCSWITCH_ALLOWED_BASE_URL + "/v1/responses")
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer " + self.candidate["api_key"])
        self.assertEqual(kwargs["json"]["model"], CCSWITCH_ASSISTANT_MODEL)
        self.assertLessEqual(kwargs["json"]["max_output_tokens"], 16)
        self.assertFalse(kwargs["json"]["stream"])

    async def test_changed_key_and_expired_success_require_new_request(self):
        self.response()
        await ccswitch_import.validate_codex_candidate(self.candidate)
        await ccswitch_import.validate_codex_candidate({**self.candidate, "api_key": "sk-changed"})
        fingerprint, _ = ccswitch_import._verified_candidate
        ccswitch_import._verified_candidate = (fingerprint, 0)
        await ccswitch_import.validate_codex_candidate({**self.candidate, "api_key": "sk-changed"})
        self.assertEqual(self.client.post.await_count, 3)

    async def test_auth_quota_redirect_and_server_failures_are_not_cached_or_exposed(self):
        for status in (401, 402, 403, 404, 429, 302, 500):
            with self.subTest(status=status):
                self.response(status, {"error": self.candidate["api_key"]})
                result = await ccswitch_import.validate_codex_candidate(self.candidate)
                self.assertFalse(result["ok"])
                self.assertNotIn(self.candidate["api_key"], json.dumps(result))
                self.assertEqual(ccswitch_import._verified_candidate, ("", 0))
        self.response()
        self.assertTrue((await ccswitch_import.validate_codex_candidate(self.candidate))["ok"])

    async def test_http_200_requires_real_model_output(self):
        for payload in ({}, [], {"status": "failed", "error": {"message": "secret"}},
                        {"status": "incomplete", "output": []},
                        {"status": "completed", "output": [{"type": "message", "content": None}]}):
            with self.subTest(payload=payload):
                self.response(payload=payload)
                self.assertFalse((await ccswitch_import.validate_codex_candidate(self.candidate))["ok"])

    async def test_timeout_network_and_html_fail_safely(self):
        for error in (httpx.ReadTimeout("secret"), httpx.ConnectError("secret"), TimeoutError("secret")):
            self.client.post.side_effect = error
            result = await ccswitch_import.validate_codex_candidate(self.candidate)
            self.assertFalse(result["ok"])
            self.assertNotIn("secret", result["message"])
        self.client.post.side_effect = None
        self.client.post.return_value = httpx.Response(200, text="<html>login</html>")
        self.assertFalse((await ccswitch_import.validate_codex_candidate(self.candidate))["ok"])

    async def test_invalid_target_never_sends_secret(self):
        result = await ccswitch_import.validate_codex_candidate({**self.candidate, "base_url": "https://other.example.com"})
        self.assertFalse(result["ok"])
        self.client.post.assert_not_called()

    async def test_failed_validation_blocks_import_without_saving(self):
        with patch.object(main, "require_local_admin"), patch.object(main, "ecommerce_assistant_config_is_empty", return_value=True), patch.object(
            main, "read_current_codex_candidate", return_value=self.candidate
        ), patch.object(ccswitch_import, "validate_codex_candidate", new=AsyncMock(return_value={"ok":False,"message":"密钥无效"})), patch.object(
            main, "import_ccswitch_assistant_candidate"
        ) as save:
            with self.assertRaises(main.HTTPException) as caught:
                await main.import_onboarding_ai_assistant(object())
            self.assertEqual(caught.exception.status_code, 422)
            save.assert_not_called()

    async def test_existing_manual_config_skips_probe_and_import(self):
        with patch.object(main, "require_local_admin"), patch.object(main, "ecommerce_assistant_config_is_empty", return_value=False), patch.object(
            ccswitch_import, "validate_codex_candidate", new=AsyncMock()
        ) as probe:
            self.assertEqual((await main.validate_onboarding_ai_assistant(object()))["status"], "configured")
            self.assertFalse((await main.import_onboarding_ai_assistant(object()))["imported"])
            probe.assert_not_called()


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
        boot = self.source.split('async function restoreActivePage()', 1)[1]
        self.assertLess(boot.index('finishStudioBoot();'), boot.index('void ensureShiyingApiKeyOnboarding();'))


if __name__ == "__main__":
    unittest.main()
