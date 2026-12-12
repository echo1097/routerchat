import sqlite3
import unittest

from backend.core.appSettings import readAppSettings, writeAppSettings
from backend.core.database import getDb
from backend.providers.openrouter.models import cacheModels
from tests.localApiHarness import LocalApiHarness


class AppSettingsTest(LocalApiHarness, unittest.TestCase):
    def test_routing_modes_switch_together_without_resetting_other_settings(self):
        initial = self.client.get("/api/settings").json()
        self.assertTrue(initial["update_checks"])
        self.assertTrue(initial["hour_prompt_cache"])
        self.client.patch("/api/settings", json={
            "cheapest_mode": True, "privacy_mode": True, "update_checks": False,
        })
        settings = self.client.patch("/api/settings", json={"nitro_mode": True}).json()
        self.assertTrue(settings["nitro_mode"])
        self.assertFalse(settings["cheapest_mode"])
        self.assertTrue(settings["privacy_mode"])
        self.assertFalse(settings["update_checks"])
        settings = self.client.patch("/api/settings", json={"cheapest_mode": True}).json()
        self.assertFalse(settings["nitro_mode"])
        self.assertTrue(settings["cheapest_mode"])
        self.assertEqual(settings, self.client.get("/api/settings").json())

    def test_invalid_model_cannot_partially_save_other_changes(self):
        cacheModels([{"id": "test/valid"}])
        writeAppSettings({"transcription_models": [{"id": "other/voice"}]})
        response = self.client.patch("/api/settings", json={
            "transcription_model": "other/voice", "default_model": "test/unknown",
        })
        self.assertEqual(response.status_code, 400)
        self.assertEqual(readAppSettings("transcription_model", "default_model"), {})

    def test_database_context_closes_and_rolls_back_on_failure(self):
        writeAppSettings({"privacy_mode": True})
        with self.assertRaises(RuntimeError), getDb() as conn:
            conn.execute("DELETE FROM app_settings")
            raise RuntimeError("abort")
        with self.assertRaises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")
        self.assertEqual(readAppSettings("privacy_mode"), {"privacy_mode": True})
