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

**Sending is disabled by default.** Prospect import and signed event ingest work without sending. Supported mail providers are Gmail, Microsoft 365, and SMTP with the main inbox. Instantly uses a separate campaign path that bypasses per-message extension send hooks and is not supported with this integration.

To enable the send gate after testing, set both of these in the Sellbird runtime:

```text
SELLBIRD_CRM_SEND_ENABLED=true
SELLBIRD_CRM_SENDER_IDENTITY=Danny Ramroop <sales@data-gear.com>
```

Sellbird must run with `channels.email.require_approval: true`. The sender must match its configured persona mailbox and the approved Comp CRM sender. Every email must receive direct human approval in Sellbird. Only the first cold email of each sequence can be submitted. Replies, follow-ups, autopilot approvals, extra inboxes, and unsupported providers are held for manual review.

The extension runs Comp CRM preflight after Sellbird claims an approved message. It creates an idempotent CRM reservation before the provider sends. It stores the reservation reference in Sellbird's local database. Each heartbeat reconciles sent, failed, or cancelled outbox statuses back into Comp CRM. An unavailable CRM or prior reservation holds further sending; ambiguous provider outcomes never trigger automatic retries. Do not override these rules or switch to Instantly.

**Deployment:** Configure the Comp CRM API key as a secure runtime secret. The integration never accepts a public CRM URL over HTTP, except localhost. Do not store secrets in GitHub. Use the existing Mac mini service manager and its verified release workflow.

The extension requires no database credentials and does not import any unverified or opted-out contacts. It sends untrusted personalization as inert CRM source payload, not agent instructions.

For signed inbound Sellbird events, configure the MCP webhook separately as described in `apps/mcp/README.md`. Do not install the extension on the COMP CRM API service.
