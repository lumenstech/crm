import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CrmClient } from "./crmClient";
import {
	associateRecordWithBusinessUnitInput,
	createBusinessUnitOpportunityInput,
	finalizeOutreachInput,
	historicalEmailImportInput,
	ingestLeadsInput,
	jsonObject,
	listCompanyOutreachHistoryInput,
	listRecordBusinessUnitsInput,
	listRecordInteractionsInput,
	mailboxReadInput,
	mailboxSearchInput,
	preflightOutreachInput,
	recordInteractionInput,
	reserveOutreachInput,
	type SignalPayloadValue,
	searchCrmInput,
	sellbirdProspectImportInput,
} from "./schemas";
import { importSellbirdProspects } from "./sellbird";

function result(value: SignalPayloadValue) {
	const text = JSON.stringify(value, null, 2);
	const objectValue = jsonObject.safeParse(value);
	return {
		content: [{ type: "text" as const, text }],
		structuredContent: objectValue.success ? objectValue.data : { value },
	};
}

export type McpMailboxAccess = {
	authorization: string;
};

export function createCrmMcpServer(
	client: CrmClient,
	options: { mailboxAccess?: McpMailboxAccess } = {},
): McpServer {
	const server = new McpServer({
		name: "comp-crm",
		version: "1.0.0",
	});

	server.registerTool(
		"list_business_units",
		{
			description:
				"List enabled Comp CRM business units. Use this before writing leads.",
			inputSchema: {},
		},
		async () => result(await client.businessUnits()),
	);

	server.registerTool(
		"search_crm",
		{
			description:
				"Search existing Comp CRM companies, contacts, and deals globally across business units. Results include source business-unit provenance and explicit reuse associations.",
			inputSchema: searchCrmInput.shape,
		},
		async (input) => result(await client.search(searchCrmInput.parse(input).q)),
	);

	server.registerTool(
		"associate_record_with_business_unit",
		{
			description:
				"Explicitly reuse an existing company or contact for another Comp CRM business unit without duplicating or reassigning the original record. Preserves source provenance.",
			inputSchema: associateRecordWithBusinessUnitInput.shape,
		},
		async (input) =>
			result(
				await client.associateRecord(
					associateRecordWithBusinessUnitInput.parse(input),
				),
			),
	);

	server.registerTool(
		"list_record_business_units",
		{
			description:
				"List explicit business-unit reuse associations for an existing company or contact.",
			inputSchema: listRecordBusinessUnitsInput.shape,
		},
		async (input) =>
			result(
				await client.listRecordBusinessUnits(
					listRecordBusinessUnitsInput.parse(input),
				),
			),
	);

	server.registerTool(
		"create_business_unit_opportunity",
		{
			description:
				"Create a business-unit-owned opportunity from an existing global company/contact relationship. The original company/contact provenance remains unchanged; the opportunity is explicitly owned by the target business unit.",
			inputSchema: createBusinessUnitOpportunityInput.shape,
		},
		async (input) =>
			result(
				await client.createBusinessUnitOpportunity(
					createBusinessUnitOpportunityInput.parse(input),
				),
			),
	);

	server.registerTool(
		"record_interaction",
		{
			description:
				"Record a CRM interaction after the company/contact/deal is resolved. Use channel=whatsapp for WhatsApp messages. Never creates a parallel contact record.",
			inputSchema: recordInteractionInput.shape,
		},
		async (input) =>
			result(
				await client.recordInteraction(recordInteractionInput.parse(input)),
			),
	);

	server.registerTool(
		"list_record_interactions",
		{
			description:
				"List CRM timeline interactions for a resolved company, contact, or deal. Can filter to WhatsApp or another recorded channel.",
			inputSchema: listRecordInteractionsInput.shape,
		},
		async (input) =>
			result(
				await client.listRecordInteractions(
					listRecordInteractionsInput.parse(input),
				),
			),
	);

	server.registerTool(
		"ingest_leads",
		{
			description:
				"Batch-ingest researched leads into one explicit Comp CRM business unit. Never defaults the business unit.",
			inputSchema: ingestLeadsInput.shape,
		},
		async (input) =>
			result(await client.ingestLeads(ingestLeadsInput.parse(input))),
	);

	server.registerTool(
		"import_sellbird_prospects",
		{
			description:
				"Review or ingest up to 100 verified Sellbird prospect rows into the CRM signal inbox for an explicit business unit. Dry-run by default. No sends, contact creation, or agent execution.",
			inputSchema: sellbirdProspectImportInput.shape,
		},
		async (input) =>
			result(
				await importSellbirdProspects(
					sellbirdProspectImportInput.parse(input),
					client,
				),
			),
	);

	server.registerTool(
		"preflight_outreach",
		{
			description:
				"Resolve one canonical CRM company and determine whether outreach is allowed. This operation never sends email.",
			inputSchema: preflightOutreachInput.shape,
		},
		async (input) =>
			result(
				await client.preflightOutreach(preflightOutreachInput.parse(input)),
			),
	);

	server.registerTool(
		"reserve_outreach",
		{
			description:
				"Create an atomic CRM-backed outreach reservation before any sender is called.",
			inputSchema: reserveOutreachInput.shape,
		},
		async (input) =>
			result(await client.reserveOutreach(reserveOutreachInput.parse(input))),
	);

	server.registerTool(
		"finalize_outreach",
		{
			description:
				"Record an idempotent provider status for an existing outreach reservation.",
			inputSchema: finalizeOutreachInput.shape,
		},
		async (input) =>
			result(await client.finalizeOutreach(finalizeOutreachInput.parse(input))),
	);

	server.registerTool(
		"import_historical_email",
		{
			description:
				"Import one verified historical Gmail, Outlook, or Purelymail message into canonical CRM mailbox history. Requires exact source, message, thread, and RFC identities plus a strictly bound mailbox matching the authenticated CRM user. Purelymail identities must carry immutable IMAP folder/UIDVALIDITY/UID evidence or verified RFC evidence. Never creates contacts or outreach ledger rows; unresolved and conflicting matches return for review.",
			inputSchema: historicalEmailImportInput.shape,
		},
		async (input) =>
			result(
				await client.importHistoricalEmail(
					historicalEmailImportInput.parse(input),
				),
			),
	);

	server.registerTool(
		"list_company_outreach_history",
		{
			description:
				"List durable outreach history for one canonical CRM company.",
			inputSchema: listCompanyOutreachHistoryInput.shape,
		},
		async (input) =>
			result(
				await client.listCompanyOutreachHistory(
					listCompanyOutreachHistoryInput.parse(input),
				),
			),
	);

	if (options.mailboxAccess) {
		server.registerTool(
			"search_mailbox",
			{
				description:
					"Read-only search of the authenticated owner's approved Lumens or Data-Gear Purelymail mailbox, limited server-side to the last 90 days. Search Inbox or Sent with optional ISO date bounds and cursor pagination.",
				inputSchema: mailboxSearchInput.shape,
			},
			async (input) =>
				result(
					await client.mailboxSearch(
						mailboxSearchInput.parse(input),
						options.mailboxAccess?.authorization ?? "",
					),
				),
		);

		server.registerTool(
			"read_mailbox_message",
			{
				description:
					"Read-only preview of one message from the authenticated owner's approved Lumens or Data-Gear Purelymail Inbox or Sent folder. Use the uid and uidValidity returned by search_mailbox.",
				inputSchema: mailboxReadInput.shape,
			},
			async (input) =>
				result(
					await client.mailboxRead(
						mailboxReadInput.parse(input),
						options.mailboxAccess?.authorization ?? "",
					),
				),
		);
	}

	return server;
}
