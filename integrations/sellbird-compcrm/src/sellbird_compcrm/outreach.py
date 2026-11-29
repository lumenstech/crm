import asyncio
import hashlib
import json
import os
from email.utils import parseaddr
from urllib.request import Request, urlopen

from sellbird.send_hooks import Hold

from .config import LIMITS


SEND_STATUS = frozenset({"sent", "failed", "cancelled"})


def _credentials():
    from . import _endpoint

    target = _endpoint()
    if target is None:
        raise RuntimeError("Comp CRM connection is not configured")
    endpoint, key, business_unit = target
    return endpoint.split("/rest/", 1)[0], key, business_unit


def _crm_post(base, key, path, payload):
    request = Request(
        base + path,
        data=json.dumps(payload).encode("utf-8"),
        headers={"x-api-key": key, "content-type": "application/json", "accept": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=LIMITS.crm_http_timeout_seconds) as response:
        result = json.load(response)
    if not isinstance(result, dict):
        raise RuntimeError("Comp CRM did not return an object")
    return result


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
    if getattr(check.config.channels.email, "provider", None) not in ("gmail", "microsoft", "smtp"):
        return Hold("Comp CRM requires a native Gmail, Microsoft or SMTP sender.")
    if item.get("approved_by") != "you":
        return Hold("A person must approve every Sellbird email before CRM reservation.")
    if item.get("kind") != "sequence" or int(item.get("step") or 1) != 1:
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
    if getattr(prospect, "status", "") in (
        "opted_out", "replied", "meeting", "closed", "lost", "contacted"
    ):
        return Hold("The recipient is not eligible for a new message.")
    if not item.get("id"):
        return Hold("Sellbird did not provide a stable message ID.")
    if item.get("status") not in ("approved", "sending"):
        return Hold("Only approved or claimed messages can pass the CRM send gate.")
    try:
        saved = await _get_reservation(check.state, item["id"])
    except Exception:
        return Hold("The CRM reservation record is unavailable.")
    if item.get("status") == "sending":
        if saved is None or saved[1] != _message_hash(item):
            return Hold("The claimed message does not match its approved CRM reservation.")
        return None
    if saved is not None:
        return Hold("A CRM reservation exists. Review the message before retrying.")
    try:
        base, key, business_unit = _credentials()
        company = str(getattr(prospect, "company", "") or "").strip()
        recipient = str(item.get("to_email") or "").strip().lower()
        if not company or not recipient:
            return Hold("The prospect needs a verified company and recipient.")
        fields = {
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
        if preflight.get("status") != "CLEAR_NEW_ACCOUNT" or not preflight.get("newOutreachPermitted"):
            return Hold("CRM preflight held this message: " + str(preflight.get("status", "unknown")))
        fields["idempotencyKey"] = "sellbird:" + str(item["id"])
        fields["metadata"] = {"source": "sellbird", "outboxId": str(item["id"]), "approvedBy": "you"}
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
            "WHERE r.finalized = 0 ORDER BY o.updated_at ASC LIMIT 100"
        ) as cursor:
            rows = await cursor.fetchall()
        for outbox_id, reservation_id, status, message_id, sent_at, error, to_email in rows:
            if status not in SEND_STATUS:
                continue
            target_status = {"sent": "SENT", "failed": "FAILED", "cancelled": "CANCELED"}[status]
            payload = {
                "reservationId": reservation_id,
                "status": target_status,
                "provider": str(ctx.config.channels.email.provider),
                "recipientEmail": to_email,
            }
            if message_id:
                payload["providerMessageId"] = message_id
            if status == "sent" and sent_at:
                payload["sentAt"] = sent_at + "Z" if "Z" not in sent_at and "+" not in sent_at else sent_at
            if status == "failed":
                payload["failureReason"] = (error or "Sellbird marked the message as failed")[:4000]
            result = await asyncio.to_thread(_crm_post, base, key, "/rest/outreach/finalize", payload)
            if result.get("status") != target_status:
                raise RuntimeError("COMP CRM did not confirm outreach finalization")
            await db.execute(
                "UPDATE compcrm_outreach SET finalized = 1 WHERE outbox_id = ? AND reservation_id = ?",
                (outbox_id, reservation_id),
            )
            await db.commit()
