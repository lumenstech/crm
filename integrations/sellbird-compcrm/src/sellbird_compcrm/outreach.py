import asyncio
import hashlib
import json
import os
from datetime import datetime, timezone
from email.utils import parseaddr

import httpx
from sellbird.send_hooks import Hold
from sellbird.state import MAYBE_SENT_PREFIX

from .config import (
    DATA_GEAR_SENDER, DATA_GEAR_SIGNATURE, DENIED_STATUSES, LIMITS, NATIVE_PROVIDERS,
    prospect_source_id,
)


def _credentials():
    from . import _endpoint

    target = _endpoint()
    if target is None:
        raise RuntimeError("Comp CRM connection is not configured")
    endpoint, key, business_unit = target
    return endpoint.split("/rest/", 1)[0], key, business_unit


def _crm_post(base, key, path, payload):
    response = httpx.post(
        base + path,
        json=payload,
        headers={"x-api-key": key, "accept": "application/json"},
        timeout=LIMITS.crm_http_timeout_seconds,
        follow_redirects=False,
    )
    response.raise_for_status()
    result = response.json()
    if not isinstance(result, dict):
        raise RuntimeError("Comp CRM did not return an object")
    return result


def _crm_qualified_company(base, key, business_unit, recipient):
    source_id = prospect_source_id(recipient)
    headers = {"x-api-key": key, "accept": "application/json"}
    with httpx.Client(headers=headers, timeout=LIMITS.crm_http_timeout_seconds, follow_redirects=False) as client:
        response = client.get(base + "/rest/ingest/signals", params={
            "project": business_unit, "source": "sellbird", "sourceId": source_id,
            "status": "mapped", "limit": 2,
        })
        response.raise_for_status()
        rows = response.json()["rows"]
        if not isinstance(rows, list) or len(rows) != 1:
            return None
        signal = rows[0]
        if (signal["project"] != business_unit or signal["source"] != "sellbird"
                or signal["sourceId"] != source_id or signal["sourceType"] != "prospect"
                or signal["mapped"] is not True):
            return None
        payload = signal["payload"]
        if (payload.get("email") != recipient or payload.get("emailStatus") != "verified"
                or payload.get("qualification", {}).get("classification") not in ("qualified", "priority")):
            return None
        response = client.get(base + f"/rest/ingest/signals/{signal['sourceRecordId']}/company-candidates")
        response.raise_for_status()
        mapping = response.json()
        if mapping["project"] == business_unit:
            company_id = mapping.get("mappedCompanyId")
            if isinstance(company_id, str) and company_id:
                return company_id
    return None


def _message_hash(item):
    payload = json.dumps({
        "recipient": str(item.get("to_email") or "").strip().lower(),
        "subject": str(item.get("subject") or ""),
        "body": str(item.get("body") or ""),
    }, sort_keys=True)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


async def _init_table(db):
    await db.execute(
        "CREATE TABLE IF NOT EXISTS compcrm_outreach ("
        "outbox_id TEXT PRIMARY KEY, reservation_id TEXT NOT NULL,"
        "message_hash TEXT NOT NULL, finalized INTEGER NOT NULL DEFAULT 0)"
    )
    await db.commit()


async def _get_reservation(state, outbox_id):
    from sellbird import storage

    async with storage.connect(state.db_path) as db:
        await _init_table(db)
        async with db.execute(
            "SELECT reservation_id, message_hash FROM compcrm_outreach WHERE outbox_id = ?",
            (outbox_id,),
        ) as cursor:
            return await cursor.fetchone()


async def _save_reservation(state, outbox_id, reservation_id, message_hash):
    from sellbird import storage

    async with storage.connect(state.db_path) as db:
        await _init_table(db)
        await db.execute(
            "INSERT INTO compcrm_outreach(outbox_id, reservation_id, message_hash) "
            "VALUES (?, ?, ?)", (outbox_id, reservation_id, message_hash),
        )
        await db.commit()


async def require_crm_approval(check):
    item = check.item
    if os.getenv("SELLBIRD_CRM_SEND_ENABLED") != "true":
        return Hold("Comp CRM sending is disabled. Review the draft and leave it pending.")
    if check.config.channels.email.provider not in NATIVE_PROVIDERS:
        return Hold("Comp CRM requires a native Gmail, Microsoft or SMTP sender.")
    if not check.config.channels.email.require_approval or item.get("approved_by") != "you":
        return Hold("A person must approve every Sellbird email before CRM reservation.")
    if item.get("kind") != "sequence" or item.get("step") != 1:
        return Hold("CRM-controlled sending supports only a first outreach email.")
    if item.get("mailbox_id"):
        return Hold("CRM-controlled sending requires the main approved inbox.")
    sender = os.getenv("SELLBIRD_CRM_SENDER_IDENTITY", "").strip()
    from_address = parseaddr(sender)[1].lower()
    persona = str(getattr(check.config.persona, "email", "") or "").strip().lower()
    if not from_address or from_address != persona:
        return Hold("The Sellbird sender does not match the approved CRM identity.")
    prospect = check.prospect
    if not prospect or getattr(prospect, "email_status", "") != "verified":
        return Hold("This recipient does not have a verified address.")
    if prospect.status in DENIED_STATUSES.union({"replied", "meeting", "closed", "lost", "contacted"}):
        return Hold("The recipient is not eligible for a new message.")
    if not item.get("id"):
        return Hold("Sellbird did not provide a stable message ID.")
    if item.get("status") not in ("approved", "sending"):
        return Hold("Only approved or claimed messages can pass the CRM send gate.")
    if item.get("status") == "approved":
        return None
    try:
        base, key, business_unit = _credentials()
        if await _get_reservation(check.state, item["id"]) is not None:
            return Hold("A CRM reservation exists. Review the message before retrying.")
        if business_unit == "data-gear" and (
            sender != DATA_GEAR_SENDER
            or DATA_GEAR_SIGNATURE not in item["body"].replace("\r\n", "\n").strip()
        ):
            return Hold("Data-Gear outreach requires its approved sender and signature.")
        company = str(getattr(prospect, "company", "") or "").strip()
        recipient = str(item.get("to_email") or "").strip().lower()
        if not company or not recipient or recipient != prospect.email.strip().lower():
            return Hold("The prospect needs a verified company and recipient.")
        if await check.state.is_suppressed(recipient):
            return Hold("The recipient is suppressed in Sellbird.")
        company_id = await asyncio.to_thread(_crm_qualified_company, base, key, business_unit, recipient)
        if not company_id:
            return Hold("Qualify the synced prospect and resolve its company in COMP CRM.")
        fields = {
            "companyId": company_id,
            "companyName": company,
            "recipientEmail": recipient,
            "targetBusinessUnit": business_unit,
            "outreachMode": "NEW_OUTREACH",
            "senderIdentity": sender,
            "campaignType": "sellbird",
            "purpose": "Human-approved prospect outreach",
            "subject": str(item["subject"]),
            "provider": str(check.config.channels.email.provider),
            "approvedCrossBusinessContact": False,
        }
        preflight = await asyncio.to_thread(_crm_post, base, key, "/rest/outreach/preflight", fields)
        if preflight.get("status") != "CLEAR_NEW_ACCOUNT" or preflight.get("newOutreachPermitted") is not True:
            return Hold("CRM preflight held this message: " + str(preflight.get("status", "unknown")))
        fields["idempotencyKey"] = "sellbird:" + str(item["id"])
        fields["metadata"] = {
            "source": "sellbird", "outboxId": str(item["id"]),
            "approvedBy": "you", "messageHash": _message_hash(item),
        }
        reserved = await asyncio.to_thread(_crm_post, base, key, "/rest/outreach/reserve", fields)
        reservation_id = reserved.get("reservationId")
        if reserved.get("status") != "RESERVED" or not isinstance(reservation_id, str) or not reservation_id:
            return Hold("CRM did not authorize a new reservation.")
        await _save_reservation(check.state, item["id"], reservation_id, _message_hash(item))
        return None
    except Exception:
        return Hold("CRM approval is unavailable. No message was sent.")


async def reconcile_outbox(ctx):
    from sellbird import storage

    base, key, _ = _credentials()
    async with storage.connect(ctx.state.db_path) as db:
        await _init_table(db)
        async with db.execute(
            "SELECT r.outbox_id, r.reservation_id, o.status, o.message_id, o.sent_at, o.error, o.to_email "
            "FROM compcrm_outreach r JOIN outbox o ON o.id = r.outbox_id "
            "WHERE r.finalized = 0 AND o.status IN ('sent', 'failed', 'cancelled') "
            "ORDER BY o.updated_at ASC LIMIT ?", (LIMITS.reconciliation_batch_size,)
        ) as cursor:
            rows = await cursor.fetchall()
        failed = False
        for outbox_id, reservation_id, status, message_id, sent_at, error, to_email in rows:
            uncertain = status == "failed" and (error or "").startswith(MAYBE_SENT_PREFIX)
            target_status = "QUEUED" if uncertain else {
                "sent": "SENT", "failed": "FAILED", "cancelled": "CANCELED",
            }[status]
            payload = {
                "reservationId": reservation_id,
                "status": target_status,
                "provider": str(ctx.config.channels.email.provider),
                "recipientEmail": to_email,
            }
            if message_id:
                payload["providerMessageId"] = message_id
            if status == "sent" and sent_at:
                timestamp = datetime.fromisoformat(sent_at)
                payload["sentAt"] = (timestamp if timestamp.tzinfo else timestamp.replace(tzinfo=timezone.utc)).isoformat()
            if status == "failed":
                payload["failureReason"] = (error or "Sellbird marked the message as failed")[:4000]
            if uncertain:
                payload["metadata"] = {"source": "sellbird", "requiresDeliveryReview": True}
            try:
                result = await asyncio.to_thread(_crm_post, base, key, "/rest/outreach/finalize", payload)
                if result.get("status") != target_status:
                    raise RuntimeError("COMP CRM did not confirm outreach finalization")
            except Exception:
                failed = True
                continue
            await db.execute(
                "UPDATE compcrm_outreach SET finalized = 1 WHERE outbox_id = ? AND reservation_id = ?",
                (outbox_id, reservation_id),
            )
            await db.commit()
        if failed:
            raise RuntimeError("COMP CRM did not confirm every outreach result")
