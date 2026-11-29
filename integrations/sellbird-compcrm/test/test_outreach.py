import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from sellbird.agents.sender import Sender
from sellbird.config import EnvConfig, SellbirdConfig
from sellbird.extensions import TickContext
from sellbird.integrations.mail_provider import SendResult
from sellbird.models.prospect import Prospect
from sellbird.state import StateManager
from sellbird_compcrm.config import DATA_GEAR_SENDER, DATA_GEAR_SIGNATURE
from sellbird_compcrm.outreach import reconcile_outbox

ENV = {
    "COMP_CRM_BASE_URL": "http://localhost:3101",
    "COMP_CRM_API_KEY": "crm_local_test",
    "SELLBIRD_BUSINESS_UNIT": "data-gear",
    "SELLBIRD_CRM_SEND_ENABLED": "true",
    "SELLBIRD_CRM_SENDER_IDENTITY": DATA_GEAR_SENDER,
}


class OutreachTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db_path = str(Path(folder.name) / "sellbird.db")
        self.state = StateManager(self.db_path)
        await self.state.init_db()
        self.config = SellbirdConfig.model_validate({
            "persona": {
                "name": "Danny Ramroop", "email": "sales@data-gear.com", "company": "Data-Gear",
                "role": "Engineering", "linkedin": "", "tone": "direct",
            },
            "product": {
                "name": "Test product", "description": "", "pricing": "",
                "key_benefits": [], "objection_responses": {},
            },
            "icp": {"industries": [], "company_size": "", "titles": [], "geography": []},
        })
        self.config.channels.email.provider = "smtp"
        self.config.channels.email.require_approval = True
        self.sender = Sender(brain=None, state=self.state, config=self.config, env=EnvConfig())
        self.provider = Mock()
        self.provider.name = "smtp"
        self.provider.send_email = AsyncMock(return_value=SendResult(
            ok=True, message_id="<controlled@example.com>", thread_ref="controlled",
        ))
        self.sender.provider = self.provider
        self.sender.send_pacing = False
        qualification = patch("sellbird_compcrm.outreach._crm_qualified_company", return_value="company-123")
        self.qualification = qualification.start()
        self.addCleanup(qualification.stop)

    async def queue(self, email, status="pending_review", approved_by="", signature=True):
        prospect_id = await self.state.add_prospect(Prospect(
            first_name="Alex", last_name="Buyer", company="Example Corp",
            email=email, email_status="verified", email_verified=True,
        ))
        body = "Would you like to talk?"
        if signature:
            body += "\n\n" + DATA_GEAR_SIGNATURE
        return await self.state.add_outbox_item(
            prospect_id=prospect_id, to_email=email, subject="Hello", body=body,
            send_at=(datetime.now(timezone.utc) - timedelta(days=1)).replace(tzinfo=None).isoformat(),
            status=status, approved_by=approved_by,
        )

    async def test_human_approval_claim_reservation_and_restart_reconciliation(self):
        item = await self.queue("controlled@example.com")
        paths = []

        def crm_post(base, key, path, body):
            paths.append(path)
            if path.endswith("preflight"):
                return {"status": "CLEAR_NEW_ACCOUNT", "newOutreachPermitted": True}
            if path.endswith("reserve"):
                self.assertEqual(body["idempotencyKey"], f"sellbird:{item}")
                self.assertEqual(body["companyId"], "company-123")
                self.assertFalse(body["approvedCrossBusinessContact"])
                return {"status": "RESERVED", "reservationId": "r-123"}
            self.assertEqual(body["reservationId"], "r-123")
            self.assertEqual(body["providerMessageId"], "<controlled@example.com>")
            return {"status": "SENT"}

        with patch.dict(os.environ, ENV, clear=True), patch("sellbird_compcrm.outreach._crm_post", side_effect=crm_post):
            await self.sender._drain_due()
            self.provider.send_email.assert_not_called()
            self.assertEqual(paths, [])
            await self.state.approve_outbox(item)
            await self.sender._drain_due()
            self.provider.send_email.assert_awaited_once()
            self.assertEqual(paths, ["/rest/outreach/preflight", "/rest/outreach/reserve"])
            restarted = TickContext(config=self.config, state=StateManager(self.db_path))
            await reconcile_outbox(restarted)
            await reconcile_outbox(restarted)

        self.assertEqual(paths[-1], "/rest/outreach/finalize")
        self.assertEqual(len(paths), 3)

    async def test_autopilot_bad_signature_and_crm_suppression_cannot_send(self):
        await self.queue("auto@example.com", status="approved", approved_by="autopilot")
        invalid = await self.queue("unsigned@example.com", signature=False)
        suppressed = await self.queue("suppressed@example.com")
        await self.state.approve_outbox(invalid)
        await self.state.approve_outbox(suppressed)
        with patch.dict(os.environ, ENV, clear=True), patch(
            "sellbird_compcrm.outreach._crm_post",
            return_value={"status": "SUPPRESSED", "newOutreachPermitted": False},
        ) as crm:
            await self.sender._drain_due()
        self.provider.send_email.assert_not_called()
        self.assertEqual(crm.call_count, 1)
        self.assertEqual(crm.call_args.args[2], "/rest/outreach/preflight")
        self.assertEqual(crm.call_args.args[3]["recipientEmail"], "suppressed@example.com")

    async def test_unqualified_prospect_cannot_reserve_or_send(self):
        await self.state.approve_outbox(await self.queue("unqualified@example.com"))
        self.qualification.return_value = None
        with patch.dict(os.environ, ENV, clear=True), patch("sellbird_compcrm.outreach._crm_post") as crm:
            await self.sender._drain_due()
        crm.assert_not_called()
        self.provider.send_email.assert_not_called()

    async def test_uncertain_provider_outcome_keeps_reservation_in_flight(self):
        item = await self.queue("uncertain@example.com")
        await self.state.approve_outbox(item)
        self.provider.send_email.return_value = SendResult(ok=False, uncertain=True, error="timeout")
        responses = [
            {"status": "CLEAR_NEW_ACCOUNT", "newOutreachPermitted": True},
            {"status": "RESERVED", "reservationId": "r-123"},
            {"status": "QUEUED"},
        ]
        with patch.dict(os.environ, ENV, clear=True), patch(
            "sellbird_compcrm.outreach._crm_post", side_effect=responses,
        ) as crm:
            await self.sender._drain_due()
            await reconcile_outbox(TickContext(config=self.config, state=self.state))
            await self.sender._drain_due()
        self.provider.send_email.assert_awaited_once()
        payload = crm.call_args.args[3]
        self.assertEqual(payload["status"], "QUEUED")
        self.assertTrue(payload["metadata"]["requiresDeliveryReview"])
