import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from canvas_core.auth import AuthManager
from canvas_core.database import CanvasDatabase
from canvas_core.secrets import DpapiProtector, MacOSKeychainProtector, SecretStore


class SecurityTests(unittest.TestCase):
    def make_database(self, root: str) -> CanvasDatabase:
        database = CanvasDatabase(Path(root) / "canvas.db")
        database.initialize()
        return database

    def test_secret_import_verifies_then_removes_plaintext(self):
        with tempfile.TemporaryDirectory() as root:
            database = self.make_database(root)
            protect = lambda value: value.encode("utf-8")[::-1]
            unprotect = lambda value: bytes(value)[::-1].decode("utf-8")
            store = SecretStore(database, protect, unprotect)
            source = Path(root) / "secrets.env"
            source.write_text('API_KEY="sensitive-value"\nEMPTY=\n', encoding="utf-8")
            report = store.import_env_files([source])
            self.assertEqual(report, {"files": 1, "values": 2, "removed": 1})
            self.assertFalse(source.exists())
            self.assertEqual(store.get("API_KEY"), "sensitive-value")
            self.assertNotIn(b"sensitive-value", (Path(root) / "canvas.db").read_bytes())

    @unittest.skipUnless(os.name == "nt", "DPAPI 仅在 Windows 验证")
    def test_dpapi_round_trip(self):
        protector = DpapiProtector()
        protected = protector.protect("仅当前 Windows 用户可读取")
        self.assertNotIn("仅当前 Windows 用户可读取".encode("utf-8"), protected)
        self.assertEqual(protector.unprotect(protected), "仅当前 Windows 用户可读取")

    def test_macos_keychain_protector_creates_key_and_encrypts_values(self):
        calls = []

        def runner(arguments, **_kwargs):
            calls.append(arguments)
            if arguments[1] == "find-generic-password" and len(calls) == 1:
                return type("Result", (), {"returncode": 44, "stdout": "", "stderr": "missing"})()
            if arguments[1] == "add-generic-password":
                return type("Result", (), {"returncode": 0, "stdout": "", "stderr": ""})()
            key = next(call[-1] for call in calls if call[1] == "add-generic-password")
            return type("Result", (), {"returncode": 0, "stdout": key + "\n", "stderr": ""})()

        with unittest.mock.patch("canvas_core.secrets.sys.platform", "darwin"):
            protector = MacOSKeychainProtector(runner=runner)
        protected = protector.protect("macOS API 密钥")
        self.assertNotIn("macOS API 密钥".encode(), protected)
        self.assertEqual(protector.unprotect(protected), "macOS API 密钥")
        self.assertEqual(calls[0][0], "security")
        self.assertIn("-U", calls[1])

    def test_desktop_bootstrap_token_allows_bounded_immediate_replays(self):
        with tempfile.TemporaryDirectory() as root:
            database = self.make_database(root)
            auth = AuthManager(database, desktop_token="desktop-once")
            desktop_session, desktop = auth.consume_desktop_token("desktop-once")
            self.assertEqual(desktop.client_type, "desktop")
            self.assertIsNotNone(auth.authenticate(desktop_session))
            for _ in range(64):
                replay_session, replay_identity = auth.consume_desktop_token("desktop-once")
                self.assertEqual(replay_identity.client_type, "desktop")
                self.assertIsNotNone(auth.authenticate(replay_session))
            with self.assertRaises(PermissionError):
                auth.consume_desktop_token("desktop-once")

    def test_desktop_bootstrap_token_rejects_wrong_or_expired_replay(self):
        with tempfile.TemporaryDirectory() as root:
            database = self.make_database(root)
            clock = [100.0]
            auth = AuthManager(
                database,
                desktop_token="desktop-once",
                desktop_replay_window_seconds=15.0,
                clock=lambda: clock[0],
            )
            with self.assertRaises(PermissionError):
                auth.consume_desktop_token("wrong-token")
            auth.consume_desktop_token("desktop-once")
            clock[0] += 300.1
            with self.assertRaises(PermissionError):
                auth.consume_desktop_token("desktop-once")

    def test_native_runtime_credential_is_repeatable_and_scoped_to_process(self):
        with tempfile.TemporaryDirectory() as root:
            database = self.make_database(root)
            auth = AuthManager(database, desktop_token="native-current", desktop_replay_limit=0)
            session = auth.desktop_runtime_session("native-current")
            for _ in range(100):
                self.assertEqual(auth.desktop_runtime_session("native-current"), session)
            self.assertIsNotNone(auth.authenticate(session))
            for invalid in ("", "wrong"):
                with self.assertRaises(PermissionError):
                    auth.desktop_runtime_session(invalid)
            restarted = AuthManager(database, desktop_token="native-next")
            self.assertIsNone(restarted.authenticate(session))
            with self.assertRaises(PermissionError):
                restarted.desktop_runtime_session("native-current")


if __name__ == "__main__":
    unittest.main()
