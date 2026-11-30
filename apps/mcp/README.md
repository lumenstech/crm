# Comp CRM MCP

Remote MCP facade for Comp CRM.

## Tools

- `list_business_units`
- `search_crm`
- `list_record_business_units`
- `associate_record_with_business_unit`
- `ingest_leads`
- `import_sellbird_prospects` (dry-run default)
- `create_business_unit_opportunity`
- `record_interaction`
- `list_record_interactions`
- `search_mailbox` (OAuth only; approved Lumens or Data-Gear Purelymail Inbox or Sent, last 90 days)
- `read_mailbox_message` (OAuth only; read-only message preview)

The required workflow is global search first, reuse and associate existing records, ingest only genuinely new records, then create qualified opportunities after association.

No direct database access is used by the MCP process. The MCP service calls the existing Comp CRM REST API with a dedicated Better Auth API key.

## Runtime

Production is a long-running Bun process bound to loopback:

```text
HOST=127.0.0.1
PORT=3103
COMP_CRM_BASE_URL=http://127.0.0.1:3101
COMP_CRM_API_KEY=crm_...
MCP_CALLER_TOKENS=<strong caller token>
WHATSAPP_BUSINESS_UNIT=data-gear
META_VERIFY_TOKEN=<Meta webhook verify token>
META_APP_SECRET=<Meta app secret>
```

`MCP_CALLER_TOKENS` may be a single bare token or a JSON object whose keys are accepted tokens.

Endpoints:

- `GET /health`
- `GET /ready`
- `POST /mcp`
- `GET /webhooks/whatsapp`
- `POST /webhooks/whatsapp`
- `POST /webhooks/sellbird`
- `POST /webhooks/sellbird/<business-unit>`

The MCP endpoint requires `Authorization: Bearer ...`.

The mailbox tools are registered only for a verified OAuth identity whose email is
`danny@lumenstechnology.com`. Legacy shared caller tokens retain the existing
CRM tools but cannot access mailbox tools. Mailbox access is enforced again by
the CRM API, including an exact allowlist (`danny@lumenstechnology.com` and
`sales@data-gear.com`), mailbox exclusions, read-only IMAP mode, and the 90-day
window. Other mailboxes remain denied.

The WhatsApp webhook verifies Meta signatures. Inbound messages match contacts by normalized phone number. Unique matches become CRM activities. Unknown or ambiguous senders enter the existing lead-ingest queue.

## Validation

```sh
bun run check-types
bun run lint
bun test
bun run build
```

Do not give this process `DATABASE_URL`.

Deployment references are under `deploy/`.

## Sellbird integration

Sellbird discovers companies, verifies addresses, drafts messages, and records replies.
Comp CRM remains the record of truth for business-unit ownership, account deduplication, contacts, and outbound approvals.

Set `SELLBIRD_WEBHOOK_SECRET` and `SELLBIRD_BUSINESS_UNIT` in the MCP service runtime. Keep the secret out of the repository. Configure Sellbird's webhook `url` as `https://YOUR-MCP-HOST/webhooks/sellbird` with the same secret. Sellbird signs the raw body and sends `Sellbird-Signature`, `Sellbird-Event`, and `Sellbird-Delivery`.

```yaml
webhooks:
  - url: https://YOUR-MCP-HOST/webhooks/sellbird
    secret_env: SELLBIRD_WEBHOOK_SECRET
    events: [lead.created, reply.received, meeting.booked, stage.changed]
```

The endpoint refuses missing configuration, invalid signatures, stale timestamps, mismatched event headers, and malformed events. Each event enters the existing CRM source-signal inbox using its Sellbird event ID. CRM deduplicates deliveries. Reply bodies are not imported and cannot issue commands. No outbound email is sent.

For additional business units, configure `SELLBIRD_WEBHOOK_SECRETS_JSON` in the MCP runtime as a JSON object mapping each approved CRM business-unit slug to its own signing secret. The scoped endpoint is `/webhooks/sellbird/<business-unit>`. Route each profile to its exact endpoint and store its matching secret in that profile’s environment as `SELLBIRD_WEBHOOK_SECRET`. Generate a distinct secret for each profile and retain the legacy endpoint configuration for an existing deployment. A secret used by the legacy endpoint cannot be reused on a scoped endpoint.

Run one Sellbird service per unit. Set its `SELLBIRD_HOME` to a dedicated directory for its configuration, prospect database, and local receipts. Set `SELLBIRD_BUSINESS_UNIT` to the same unit as the webhook URL and use the scoped CRM credential provided for that unit. Start with email and `SELLBIRD_CRM_SEND_ENABLED` disabled. For PartWall, verify a controlled prospect and repeat delivery in `partwall`, and check that neither adds a record in `data-gear`.

To import Sellbird's verified prospects, run `sellbird export` and parse its CSV into JSON objects with the exported column names. Call the MCP `import_sellbird_prospects` tool with an explicit `businessUnit` and up to 100 rows in `prospects`. Run with `dryRun: true` first. Set `dryRun: false` to ingest. Only verified, unsuppressed rows with a company are accepted. Risky addresses are excluded. Prospects enter the CRM source-signal inbox for review. This import does not create contacts, approve sequences, or send emails.

Always complete the existing CRM search, association, preflight, reservation, human approval, and finalization procedures before external outbound sending. Sellbird sending stays disabled by default. The optional `integrations/sellbird-compcrm` extension gates the native first-send path with a direct human approval, CRM preflight and reservation, then reconciles delivery status during a later tick. Set `SELLBIRD_CRM_SEND_ENABLED=true` only after credentials and live tests are verified. Instantly, additional inboxes, follow-ups and automated replies are not authorized by the extension. The webhook alone is **not** a send authorization gate.

`apps/mcp` has no database credentials. Use HTTPS with a reverse proxy in front of the loopback MCP process. Do not expose port 3103 directly.
