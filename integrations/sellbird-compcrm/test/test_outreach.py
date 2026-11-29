import asyncio
import importlib.util
import pathlib
import sys
import types
import unittest
from types import SimpleNamespace
from unittest.mock import patch, AsyncMock

repo = pathlib.Path(__file__).resolve().parents[1]
sellbird = types.ModuleType("sellbird")
sellbird.__path__ = []
hooks = types.ModuleType("sellbird.send_hooks")


class Hold:
    def __init__(self, reason):
        self.reason = reason


hooks.Hold = Hold
sys.modules["sellbird"] = sellbird
sys.modules["sellbird.send_hooks"] = hooks
pkg = types.ModuleType("sellbird_compcrm")
pkg.__path__ = [str(repo / "src" / "sellbird_compcrm")]
pkg._endpoint = lambda: ("http://127.0.0.1:3101/rest/ingest/signals/batch", "crm_key", "data-gear")
sys.modules["sellbird_compcrm"] = pkg
spec = importlib.util.spec_from_file_location("sellbird_compcrm.outreach", repo / "src" / "sellbird_compcrm" / "outreach.py")
bridge = importlib.util.module_from_spec(spec)
sys.modules["sellbird_compcrm.outreach"] = bridge
spec.loader.exec_module(bridge)


def check(status="approved", approved_by="you", kind="sequence", email_status="verified", provider="gmail", mailbox=""):
    item = {
        "status": status, "approved_by": approved_by, "kind": kind, "step": 1,
        "mailbox_id": mailbox, "id": "outbox-123", "to_email": "buyer@example.org",
        "subject": "Hello", "body": "Can we talk?",
    }
    persona = SimpleNamespace(email="sales@data-gear.com")
    config = SimpleNamespace(channels=SimpleNamespace(email=SimpleNamespace(provider=provider)), persona=persona)
    prospect = SimpleNamespace(email_status=email_status, company="Example Corp", status="new")
    return SimpleNamespace(item=item, config=config, prospect=prospect, state=SimpleNamespace(db_path="test"))


class OutreachTests(unittest.TestCase):
    def test_disabled_by_default(self):
        with patch.dict("os.environ", {}, clear=True):
            verdict = asyncio.run(bridge.require_crm_approval(check(status="sending")))
        self.assertIsInstance(verdict, Hold)

    def test_sender_and_approval_restrictions(self):
        config = {
            "SELLBIRD_CRM_SEND_ENABLED": "true",
            "SELLBIRD_CRM_SENDER_IDENTITY": "Danny Ramroop <sales@data-gear.com>",
        }
        for item in [
            check(approved_by="autopilot"), check(provider="instantly"),
            check(mailbox="extra"), check(email_status="risky"), check(kind="reply"),
        ]:
            with patch.dict("os.environ", config, clear=True):
                verdict = asyncio.run(bridge.require_crm_approval(item))
            self.assertIsInstance(verdict, Hold)

    def test_approved_email_creates_crm_reservation(self):
        config = {
            "SELLBIRD_CRM_SEND_ENABLED": "true",
            "SELLBIRD_CRM_SENDER_IDENTITY": "Danny Ramroop <sales@data-gear.com>",
        }
        calls = []
        def post(base, key, path, payload):
            calls.append((path, payload))
            if path.endswith("preflight"):
                return {"status": "CLEAR_NEW_ACCOUNT", "newOutreachPermitted": True}
            return {"status": "RESERVED", "reservationId": "r-123"}
        with patch.dict("os.environ", config, clear=True), patch.object(bridge, "_crm_post", side_effect=post):
            with patch.object(bridge, "_get_reservation", new=AsyncMock(return_value=None)):
                with patch.object(bridge, "_save_reservation", new=AsyncMock()) as save:
                    verdict = asyncio.run(bridge.require_crm_approval(check(status="approved")))
        self.assertIsNone(verdict)
        self.assertEqual([path for path, _ in calls], ["/rest/outreach/preflight", "/rest/outreach/reserve"])
        self.assertFalse(calls[1][1]["approvedCrossBusinessContact"])
        self.assertEqual(calls[1][1]["idempotencyKey"], "sellbird:outbox-123")
        self.assertEqual(save.await_args.args[1:3], ("outbox-123", "r-123"))

    def test_suppression_halts_before_reservation(self):
        config = {
            "SELLBIRD_CRM_SEND_ENABLED": "true",
            "SELLBIRD_CRM_SENDER_IDENTITY": "Danny Ramroop <sales@data-gear.com>",
        }
        calls = []
        def post(base, key, path, payload):
            calls.append(path)
            return {"status": "SUPPRESSED", "newOutreachPermitted": False}
        with patch.dict("os.environ", config, clear=True), patch.object(bridge, "_crm_post", side_effect=post):
            with patch.object(bridge, "_get_reservation", new=AsyncMock(return_value=False)):
                verdict = asyncio.run(bridge.require_crm_approval(check(status="approved")))
        self.assertIsInstance(verdict, Hold)
        self.assertEqual(calls, ["/rest/outreach/preflight"])

    def test_claimed_message_requires_exact_prior_reservation(self):
        config = {
            "SELLBIRD_CRM_SEND_ENABLED": "true",
            "SELLBIRD_CRM_SENDER_IDENTITY": "Danny Ramroop <sales@data-gear.com>",
        }
        claim = check(status="sending")
        digest = bridge._message_hash(claim.item)
        with patch.dict("os.environ", config, clear=True):
            with patch.object(bridge, "_get_reservation", new=AsyncMock(return_value=("r-123", digest))):
                self.assertIsNone(asyncio.run(bridge.require_crm_approval(claim)))
            with patch.object(bridge, "_get_reservation", new=AsyncMock(return_value=("r-123", "changed"))):
                self.assertIsInstance(asyncio.run(bridge.require_crm_approval(claim)), Hold)
            with patch.object(bridge, "_get_reservation", new=AsyncMock(return_value=None)):
                self.assertIsInstance(asyncio.run(bridge.require_crm_approval(claim)), Hold)

    def test_existing_reservation_halts_retry(self):
        config = {
            "SELLBIRD_CRM_SEND_ENABLED": "true",
            "SELLBIRD_CRM_SENDER_IDENTITY": "Danny Ramroop <sales@data-gear.com>",
        }
        with patch.dict("os.environ", config, clear=True), patch.object(bridge, "_get_reservation", new=AsyncMock(return_value=True)):
            verdict = asyncio.run(bridge.require_crm_approval(check(status="sending")))
        self.assertIsInstance(verdict, Hold)


if __name__ == "__main__":
    unittest.main()
