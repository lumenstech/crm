from sellbird.config import load_config, load_env
from sellbird.extensions import registry

from . import _endpoint, require_crm_approval, sync
from .config import NATIVE_PROVIDERS


def main():
    config = load_config()
    load_env()
    if _endpoint() is None:
        raise SystemExit("Configure the COMP CRM API origin, API key and business unit.")
    email = config.channels.email
    if email.provider not in NATIVE_PROVIDERS or not email.require_approval:
        raise SystemExit("COMP CRM requires a native email provider and human approval.")
    hooks = registry()
    if (hooks.send_rules.get("compcrm.approval") is not require_crm_approval
            or hooks.tick_steps.get("compcrm.sync") is not sync):
        raise SystemExit("The COMP CRM Sellbird extension did not load.")

    from sellbird.main import main as run_sellbird

    run_sellbird()
