# Sellbird → COMP CRM extension

This optional Sellbird extension syncs verified prospects into the existing COMP CRM source-signal inbox.

Install alongside Sellbird in the same Python environment:

```sh
pip install -e integrations/sellbird-compcrm
```

Configure the Sellbird runtime environment:

```text
COMP_CRM_BASE_URL=https://your-crm-api.example.com
COMP_CRM_API_KEY=crm_your_scoped_key
SELLBIRD_BUSINESS_UNIT=data-gear
```

Run `sellbird run`. The extension syncs up to 300 prospects per heartbeat, in batches of 100, across subsequent heartbeats. CRM deduplicates by source and a hashed prospect email. It does not create contacts, deals, or activities. Missing configuration disables synchronization.

**Every Sellbird email is held.** This extension registers a send rule that blocks external sends, even after approval inside Sellbird. Keep this rule until a second phase wires authoritative COMP CRM preflight, atomic reservation, and human approval into the pre-send path. The existing CRM outreach API and ledger remain the source of truth.

The extension requires no database credentials and does not import any unverified or opted-out contacts. It sends untrusted personalization as inert CRM source payload, not agent instructions.

For signed inbound Sellbird events, configure the MCP webhook separately as described in `apps/mcp/README.md`. Do not install the extension on the COMP CRM API service.
