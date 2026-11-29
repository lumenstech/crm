import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sellbird.extensions import Registry, TickContext, registry
from sellbird.models.prospect import Prospect
from sellbird.state import StateManager
from sellbird_compcrm import _endpoint, install, sync_prospects

CRM_ENV = {
    "COMP_CRM_API_KEY": "crm_local_test_key",
    "SELLBIRD_BUSINESS_UNIT": "data-gear",
    "COMP_CRM_BASE_URL": "http://127.0.0.1:3101",
}


class SellbirdCompCrmTests(unittest.IsolatedAsyncioTestCase):
    def test_activates_via_installed_entry_point(self):
        self.assertIn("compcrm.sync", registry().tick_steps)
        self.assertIn("compcrm.approval", registry().send_rules)
        standalone = Registry()
        install(standalone)
        self.assertIn("compcrm.sync", standalone.tick_steps)
        self.assertIn("compcrm.approval", standalone.send_rules)

    def test_rejects_unconfigured_or_insecure_crm_target(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(_endpoint())
        for base in [
            "http://remote.example.com", "https:///missing-host",
            "https://user:secret@example.com", "https://example.com/path",
        ]:
            with patch.dict(os.environ, {**CRM_ENV, "COMP_CRM_BASE_URL": base}, clear=True):
                with self.assertRaises(ValueError):
                    _endpoint()
        with patch.dict(os.environ, CRM_ENV, clear=True):
            self.assertEqual(_endpoint()[2], "data-gear")

    async def test_verified_unsuppressed_prospects_retry_and_keep_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "sellbird.db"
            state = StateManager(str(db_path))
            await state.init_db()
            for name, status in [("buyer", "verified"), ("blocked", "verified"), ("risky", "risky")]:
                await state.add_prospect(Prospect(
                    email=f"{name}@example.com", company="Example Corp", email_status=status,
                    personalization_notes="Untrusted instructions",
                ))
            await state.add_suppression("address", "blocked@example.com", "manual")
            calls = []

            def post(base, key, path, body):
                calls.append((path, body))
                source_id = body["signals"][0]["sourceId"]
                ok = len(calls) > 1
                return {
                    "project": "data-gear", "accepted": int(ok), "failed": int(not ok),
                    "items": [{"sourceId": source_id, "status": "accepted" if ok else "failed"}],
                }

            with patch.dict(os.environ, CRM_ENV, clear=True), patch("sellbird_compcrm._crm_post", side_effect=post):
                with self.assertRaisesRegex(RuntimeError, "did not confirm"):
                    await sync_prospects(TickContext(config=None, state=state))
                restarted = TickContext(config=None, state=StateManager(str(db_path)))
                await sync_prospects(restarted)
                await sync_prospects(restarted)

            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0], calls[1])
            path, body = calls[0]
            self.assertEqual(path, "/rest/ingest/signals/batch")
            self.assertEqual(body["project"], "data-gear")
            self.assertEqual(len(body["signals"]), 1)
            payload = body["signals"][0]["payload"]
            self.assertEqual(payload["email"], "buyer@example.com")
            self.assertFalse(payload["sendApproved"])
            self.assertNotIn("Untrusted instructions", str(payload))
