# Sellbird → COMP CRM extension

This optional Sellbird extension syncs verified prospects into the existing COMP CRM source-signal inbox.

Install alongside Sellbird in the same Python environment:

```sh
pip install 'sellbird @ git+https://github.com/ethanplusai/sellbird.git@8c743f1c475f61f7b2c04e50501cf6938a126ed6' ./integrations/sellbird-compcrm
```

Configure the Sellbird runtime environment:

```text
COMP_CRM_BASE_URL=https://your-crm-api.example.com
COMP_CRM_API_KEY=crm_your_scoped_key
SELLBIRD_BUSINESS_UNIT=data-gear
```

Start the service with `sellbird-compcrm`. This command checks the CRM configuration, the native email provider, the approval setting and both extension hooks before starting Sellbird. The extension checks up to 300 prospects per heartbeat and syncs pending prospects in batches of 100. Sellbird stores accepted receipts locally. CRM deduplicates by business unit, source, and hashed prospect email. Review and qualify these signals in the CRM signal inbox.

**Sending is disabled by default.** Prospect import and signed event ingest work without sending. Supported mail providers are Gmail, Microsoft 365, and SMTP with the main inbox. Instantly uses a separate campaign path that bypasses per-message extension send hooks and is not supported with this integration.

To enable the send gate after testing, set both of these in the Sellbird runtime:

```text
SELLBIRD_CRM_SEND_ENABLED=true
SELLBIRD_CRM_SENDER_IDENTITY=Danny Ramroop <sales@data-gear.com>
```

Sellbird must run with `channels.email.require_approval: true`. The sender must match its configured persona mailbox and the approved Comp CRM sender. Every email must receive direct human approval in Sellbird. Only the first cold email of each sequence can be submitted. Replies, follow-ups, autopilot approvals, extra inboxes, and unsupported providers are held for manual review.

Resolve the synced prospect to its canonical company and qualify the signal in the selected CRM business unit. Approve the draft in Sellbird. Once Sellbird claims the approved message, the extension checks the CRM qualification, runs CRM preflight, and saves the reservation reference locally. Each heartbeat reconciles sent, failed, or cancelled outbox results. An ambiguous provider result stays in flight in CRM and requires delivery review. A prior reservation or unavailable CRM holds further sending.

Configure the CRM API key as a secure runtime secret. Use an HTTPS CRM API origin or HTTP loopback. Run the guarded launcher from the service manager that owns the Sellbird process.

The extension imports verified, unsuppressed prospects. Reply bodies and prospect personalization remain in Sellbird.

For signed inbound Sellbird events, configure the MCP webhook separately as described in `apps/mcp/README.md`. Do not install the extension on the COMP CRM API service.
