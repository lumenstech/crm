from dataclasses import dataclass

@dataclass(frozen=True)
class SellbirdLimits:
    prospects_per_tick: int = 300
    batch_size: int = 100
    crm_http_timeout_seconds: int = 15

LIMITS = SellbirdLimits()

DENIED_STATUSES = frozenset({
    "opted_out",
    "unsubscribed",
    "bounced",
    "do_not_contact",
    "blocked",
    "spam_complaint",
})
