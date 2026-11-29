import asyncio
import hashlib
import json
import math
import os
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from .outreach import require_crm_approval, reconcile_outbox

PROSPECTS_PER_TICK = 300
BATCH_SIZE = 100
DENIED_STATUSES = frozenset({
    "opted_out", "unsubscribed", "bounced",
    "do_not_contact", "blocked", "spam_complaint",
})
_cursor = 0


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
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("COMP_CRM_BASE_URL cannot include credentials or query parameters")
    return base + "/rest/ingest/signals/batch", key, business_unit


def _url(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    parsed = urlparse(value)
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
    if len(address) > 320 or "@" not in address or address.startswith("@"):
        return None
    try:
        score = float(row.get("score") or 0)
    except (ValueError, TypeError):
        score = 0.0
    if not math.isfinite(score) or score < 0 or score > 100:
        score = 0.0
    website = _url(row.get("website"))
    digest = hashlib.sha256(address.encode("utf-8")).hexdigest()
    return {
        "source": "sellbird",
        "sourceType": "prospect",
        "sourceId": "prospect:" + digest,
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
            "personalizationUntrusted": str(row.get("personalization") or "")[:2000] or None,
            "emailStatus": "verified",
            "requiresHumanReview": True,
            "sendApproved": False,
        },
    }


def _post(endpoint, key, business_unit, signals):
    data = json.dumps({"project": business_unit, "signals": signals}).encode("utf-8")
    request = Request(
        endpoint,
        data=data,
        headers={
            "x-api-key": key,
            "content-type": "application/json",
            "accept": "application/json",
        },
        method="POST",
    )
    with urlopen(request, timeout=15) as response:
        result = json.load(response)
    if (not isinstance(result, dict) or result.get("project") != business_unit
            or result.get("failed") != 0 or result.get("accepted") != len(signals)
            or not isinstance(result.get("items"), list)
            or len(result["items"]) != len(signals)
            or {item.get("sourceId") for item in result["items"]} != {signal["sourceId"] for signal in signals}
            or any(item.get("status") != "accepted" for item in result["items"])):
        raise RuntimeError("Comp CRM rejected or did not confirm a Sellbird signal batch")


async def sync_prospects(ctx):
    global _cursor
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
    start = _cursor % len(rows)
    count = min(PROSPECTS_PER_TICK, len(rows))
    selected = [rows[(start + index) % len(rows)] for index in range(count)]
    signals = [signal for row in selected if (signal := _signal(row)) is not None]
    endpoint, key, business_unit = destination
    for i in range(0, len(signals), BATCH_SIZE):
        await asyncio.to_thread(_post, endpoint, key, business_unit, signals[i:i + BATCH_SIZE])
    _cursor = (start + count) % len(rows)


async def sync(ctx):
    try:
        await sync_prospects(ctx)
    finally:
        if _endpoint() is not None:
            await reconcile_outbox(ctx)


def install(registry):
    registry.add_tick_step("compcrm.sync", sync)
    registry.add_send_rule("compcrm.approval", require_crm_approval)
