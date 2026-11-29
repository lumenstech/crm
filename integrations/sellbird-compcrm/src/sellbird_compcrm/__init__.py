import asyncio
import hashlib
import math
import os
import re
from urllib.parse import urlparse

from .config import DENIED_STATUSES, LIMITS, prospect_source_id
from .outreach import _crm_post, require_crm_approval, reconcile_outbox


def _endpoint():
    base = os.getenv("COMP_CRM_BASE_URL", "").strip().rstrip("/")
    key = os.getenv("COMP_CRM_API_KEY", "").strip()
    business_unit = os.getenv("SELLBIRD_BUSINESS_UNIT", "").strip()
    if not base or not key.startswith("crm_") or not business_unit:
        return None
    parsed = urlparse(base)
    local = parsed.hostname in ("localhost", "127.0.0.1", "::1")
    if parsed.scheme != "https" and not (local and parsed.scheme == "http"):
        raise ValueError("COMP_CRM_BASE_URL must use HTTPS outside localhost")
    if not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path:
        raise ValueError("COMP_CRM_BASE_URL must be a complete CRM API origin")
    return base + "/rest/ingest/signals/batch", key, business_unit


def _url(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    try:
        parsed = urlparse(value)
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if parsed.username or parsed.password:
        return None
    return value


def _signal(row):
    address = str(row.get("email") or "").strip().lower()
    company = str(row.get("company_name") or "").strip()
    status = str(row.get("status") or "").strip().lower()
    verified = str(row.get("email_status") or "").strip().lower() == "verified"
    if not verified or status in DENIED_STATUSES or not company:
        return None
    if len(address) > 320 or not re.fullmatch(r"[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+", address):
        return None
    try:
        score = float(row.get("score") or 0)
    except (ValueError, TypeError):
        score = 0.0
    if not math.isfinite(score) or score < 0 or score > 100:
        score = 0.0
    website = _url(row.get("website"))
    return {
        "source": "sellbird",
        "sourceType": "prospect",
        "sourceId": prospect_source_id(address),
        "sourceUrl": website,
        "entity": company[:320],
        "signalScore": score,
        "tags": ["sellbird", "verified", "review-required"],
        "payload": {
            "company": company[:320],
            "domain": urlparse(website).hostname.lower().removeprefix("www.") if website else None,
            "website": website,
            "email": address,
            "firstName": str(row.get("first_name") or "")[:320] or None,
            "lastName": str(row.get("last_name") or "")[:320] or None,
            "title": str(row.get("title") or "")[:320] or None,
            "industry": str(row.get("industry") or "")[:320] or None,
            "seniority": str(row.get("seniority") or "")[:160] or None,
            "sellbirdStatus": status,
            "emailStatus": "verified",
            "requiresHumanReview": True,
            "sendApproved": False,
        },
    }


def _post(endpoint, key, business_unit, signals):
    base, path = endpoint.rsplit("/rest/", 1)
    result = _crm_post(
        base, key, "/rest/" + path, {"project": business_unit, "signals": signals},
    )
    if (result.get("project") != business_unit
            or result.get("failed") != 0 or result.get("accepted") != len(signals)
            or not isinstance(result.get("items"), list)
            or len(result["items"]) != len(signals)
            or any(not isinstance(item, dict) or item.get("status") != "accepted"
                   or not isinstance(item.get("sourceId"), str)
                   for item in result["items"])
            or {item["sourceId"] for item in result["items"]} != {signal["sourceId"] for signal in signals}):
        raise RuntimeError("Comp CRM rejected or did not confirm a Sellbird signal batch")


async def sync_prospects(ctx):
    destination = _endpoint()
    if destination is None:
        return
    from sellbird.export import collect_prospects

    rows = await collect_prospects(
        ctx.state,
        email_statuses=["verified"],
        config=ctx.config,
    )
    if not rows:
        return
    endpoint, key, business_unit = destination
    namespace = hashlib.sha256(f"{endpoint}\0{business_unit}".encode()).hexdigest()
    cursor_key = f"compcrm:cursor:{namespace}"
    start = int(await ctx.state.get_setting(cursor_key, "0")) % len(rows)
    count = min(LIMITS.prospects_per_tick, len(rows))
    selected = [rows[(start + index) % len(rows)] for index in range(count)]
    pending = {}
    for row in selected:
        signal = _signal(row)
        if signal is None:
            continue
        source_id = signal["sourceId"]
        receipt_key = f"compcrm:receipt:{namespace}:{source_id}"
        if await ctx.state.get_setting(receipt_key):
            continue
        if not await ctx.state.is_suppressed(signal["payload"]["email"]):
            pending.setdefault(source_id, (receipt_key, signal))
    signals = list(pending.values())
    failure = None
    for i in range(0, len(signals), LIMITS.batch_size):
        batch = signals[i:i + LIMITS.batch_size]
        try:
            await asyncio.to_thread(
                _post, endpoint, key, business_unit, [signal for _, signal in batch],
            )
        except Exception as error:
            failure = error
            continue
        for receipt_key, _ in batch:
            await ctx.state.set_setting(receipt_key, "accepted")
    await ctx.state.set_setting(cursor_key, str((start + count) % len(rows)))
    if failure:
        raise RuntimeError("Sellbird prospect sync did not confirm every batch") from failure


async def sync(ctx):
    try:
        await sync_prospects(ctx)
    finally:
        if _endpoint() is not None:
            await reconcile_outbox(ctx)


def install(registry):
    registry.add_tick_step("compcrm.sync", sync)
    registry.add_send_rule("compcrm.approval", require_crm_approval)
