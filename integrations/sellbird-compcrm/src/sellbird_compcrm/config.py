import hashlib
from dataclasses import dataclass

@dataclass(frozen=True)
class SellbirdLimits:
    prospects_per_tick: int = 300
    batch_size: int = 100
    crm_http_timeout_seconds: int = 15
    reconciliation_batch_size: int = 5

LIMITS = SellbirdLimits()
NATIVE_PROVIDERS = frozenset({"gmail", "microsoft", "smtp"})
DATA_GEAR_SENDER = "Danny Ramroop <sales@data-gear.com>"
DATA_GEAR_SIGNATURE = "\n".join((
    "Danny Ramroop",
    "VP of Data Center Solutions Engineering",
    "Data-Gear",
    "516-400-6149",
    "sales@data-gear.com",
    "data-gear.com",
))

DENIED_STATUSES = frozenset({
    "opted_out",
    "unsubscribed",
    "bounced",
    "do_not_contact",
    "blocked",
    "spam_complaint",
})


def prospect_source_id(address):
    return "prospect:" + hashlib.sha256(address.encode("utf-8")).hexdigest()
