import asyncio
import importlib.util
import os
import pathlib
import sys
import types
import unittest
from unittest.mock import patch

sellbird = types.ModuleType("sellbird")
sellbird.__path__ = []
hooks = types.ModuleType("sellbird.send_hooks")


class Hold:
    def __init__(self, reason):
        self.reason = reason


hooks.Hold = Hold
sys.modules["sellbird"] = sellbird
sys.modules["sellbird.send_hooks"] = hooks
root = pathlib.Path(__file__).resolve().parents[1] / "src" / "sellbird_compcrm" / "__init__.py"
spec = importlib.util.spec_from_file_location("sellbird_compcrm", root)
bridge = importlib.util.module_from_spec(spec)
sys.modules["sellbird_compcrm"] = bridge
spec.loader.exec_module(bridge)


class SellbirdCompCrmTests(unittest.TestCase):
    def test_accepts_only_verified_unsuppressed_prospects(self):
        row = {
            "email": "Buyer@Example.com",
            "email_status": "verified",
            "company_name": "Example Corp",
            "website": "https://example.com",
            "score": 87,
        }
        result = bridge._signal(row)
        self.assertEqual(result["payload"]["email"], "buyer@example.com")
        self.assertFalse(result["payload"]["sendApproved"])
        self.assertEqual(result["signalScore"], 87.0)
        self.assertIsNone(bridge._signal({**row, "email_status": "risky"}))
        self.assertIsNone(bridge._signal({**row, "status": "opted_out"}))
        self.assertIsNone(bridge._signal({**row, "company_name": ""}))

    def test_rejects_unconfigured_or_insecure_crm_target(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(bridge._endpoint())
        env = {
            "COMP_CRM_API_KEY": "crm_local_test_key",
            "SELLBIRD_BUSINESS_UNIT": "data-gear",
            "COMP_CRM_BASE_URL": "http://remote.example.com",
        }
        with patch.dict(os.environ, env, clear=True):
            with self.assertRaises(ValueError):
                bridge._endpoint()
        env["COMP_CRM_BASE_URL"] = "http://127.0.0.1:3101"
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(bridge._endpoint()[2], "data-gear")

    def test_hold_blocks_every_send(self):
        with patch.dict(os.environ, {}, clear=True):
            result = asyncio.run(bridge.require_crm_approval(types.SimpleNamespace(item={})))
        self.assertIsInstance(result, Hold)
        self.assertIn("disabled", result.reason)

    def test_registers_sync_and_send_gate(self):
        names = []
        class Registry:
            def add_tick_step(self, name, callback):
                names.append(("tick", name))
            def add_send_rule(self, name, callback):
                names.append(("send", name))
        bridge.install(Registry())
        self.assertEqual(names, [("tick", "compcrm.sync"), ("send", "compcrm.approval")])


if __name__ == "__main__":
    unittest.main()
