import { z } from "zod";
import { redactSecrets } from "./redact";
import type {
	AssociateRecordWithBusinessUnitInput,
	CreateBusinessUnitOpportunityInput,
	FinalizeOutreachInput,
	HistoricalEmailImportInput,
	IngestLeadsInput,
	IngestSignalInput,
	ListCompanyOutreachHistoryInput,
	ListRecordBusinessUnitsInput,
	ListRecordInteractionsInput,
	MailboxReadInput,
	MailboxSearchInput,
	PreflightOutreachInput,
	RecordInteractionInput,
	ReserveOutreachInput,
} from "./schemas";

const jsonValue = z.json();
type JsonValue = z.infer<typeof jsonValue>;

type RequestOptions = {
	method?: "GET" | "POST";
	query?: Record<string, string | undefined>;
	body?: JsonValue;
	authorization?: string;
};

type InteractionActivityPayload = {
	type: "NOTE";
	meta: {
		channel: RecordInteractionInput["channel"];
		direction: RecordInteractionInput["direction"];
		externalMessageId: string | null;
		conversationId: string | null;
		businessUnit: string | null;
		attachments: RecordInteractionInput["attachments"];
	};
	externalId?: string;
	subject?: string;
	body?: string;
	occurredAt?: string;
	companyId?: string;
	contactId?: string;
	dealId?: string;
};

export class CrmClient {
	private readonly baseUrl: string;

	constructor(
		baseUrl: string,
		private readonly apiKey: string,
	) {
		this.baseUrl = baseUrl.replace(/\/$/, "");
		if (!apiKey.startsWith("crm_")) {
			throw new Error(
				"COMP_CRM_API_KEY must be a Comp CRM API key with the crm_ prefix.",
			);
		}
	}

	businessUnits() {
		return this.request("/rest/business-units");
	}

	search(q: string) {
		return this.request("/rest/search", { query: { q } });
	}

	mailboxSearch(input: MailboxSearchInput, authorization: string) {
		return this.request("/mailbox/purelymail/mcp", {
			method: "POST",
			body: { action: "search", ...input },
			authorization,
		});
	}

	mailboxRead(input: MailboxReadInput, authorization: string) {
		return this.request("/mailbox/purelymail/mcp", {
			method: "POST",
			body: { action: "read", ...input },
			authorization,
		});
	}

	ingestSignal(input: { businessUnit: string; signal: IngestSignalInput }) {
		return this.request("/rest/ingest/signals/batch", {
			method: "POST",
			body: {
				project: input.businessUnit,
				signals: [input.signal],
			},
		});
	}

	ingestSignals(input: IngestLeadsInput) {
		return this.request("/rest/ingest/signals/batch", {
			method: "POST",
			body: { project: input.businessUnit, signals: input.signals },
		});
	}

	async ingestLeads(input: IngestLeadsInput) {
		const batch = z
			.object({
				project: z.string(),
				accepted: z.number(),
				deduplicated: z.number(),
				failed: z.number(),
				items: z.array(
					z.object({
						sourceId: z.string(),
						status: z.enum(["accepted", "failed"]),
						sourceRecordId: z.string().nullable(),
						deduplicated: z.boolean(),
						error: z.string().nullable(),
					}),
				),
			})
			.parse(
				await this.request("/rest/ingest/signals/batch", {
					method: "POST",
					body: { project: input.businessUnit, signals: input.signals },
				}),
			);

		const resolutions: JsonValue[] = [];
		for (const item of batch.items) {
			if (item.status !== "accepted" || !item.sourceRecordId) continue;
			const signal = input.signals.find(
				(candidate) => candidate.sourceId === item.sourceId,
			);
			if (!signal) continue;

			const domain = z.string().trim().min(1).safeParse(signal.payload.domain);
			const website = z
				.string()
				.trim()
				.min(1)
				.safeParse(signal.payload.website);

			try {
				const resolved = await this.request(
					`/rest/ingest/signals/${encodeURIComponent(item.sourceRecordId)}/resolve-company`,
					{
						method: "POST",
						body: {
							sourceRecordId: item.sourceRecordId,
							companyName: signal.entity ?? null,
							domain: domain.success
								? domain.data
								: website.success
									? website.data
									: null,
							createIfMissing: true,
							queueResearch: false,
						},
					},
				);
				resolutions.push({
					sourceId: item.sourceId,
					sourceRecordId: item.sourceRecordId,
					status: "resolved",
					result: resolved,
				});
			} catch (error) {
				resolutions.push({
					sourceId: item.sourceId,
					sourceRecordId: item.sourceRecordId,
					status: "resolution_failed",
					error:
						error instanceof Error
							? error.message
							: "Company resolution failed.",
				});
			}
		}

		return { ...batch, resolutions };
	}

	associateRecord(input: AssociateRecordWithBusinessUnitInput) {
		return this.request("/rest/business-units/associations", {
			method: "POST",
			body: input,
		});
	}

	listRecordBusinessUnits(input: ListRecordBusinessUnitsInput) {
		return this.request("/rest/business-units/associations", {
			query: {
				recordType: input.recordType,
				recordId: input.recordId,
			},
		});
	}

	createBusinessUnitOpportunity(input: CreateBusinessUnitOpportunityInput) {
		return this.request("/rest/business-units/opportunities", {
			method: "POST",
			body: input,
		});
	}

	preflightOutreach(input: PreflightOutreachInput) {
		return this.request("/rest/outreach/preflight", {
			method: "POST",
			body: input,
		});
	}

	reserveOutreach(input: ReserveOutreachInput) {
		return this.request("/rest/outreach/reserve", {
			method: "POST",
			body: input,
		});
	}

	finalizeOutreach(input: FinalizeOutreachInput) {
		return this.request("/rest/outreach/finalize", {
			method: "POST",
			body: input,
		});
	}

	importHistoricalEmail(input: HistoricalEmailImportInput) {
		return this.request("/rest/mailbox/import/email", {
			method: "POST",
			body: input,
		});
	}

	listCompanyOutreachHistory(input: ListCompanyOutreachHistoryInput) {
		return this.request("/rest/outreach/history", {
			query: {
				companyId: input.companyId,
				targetBusinessUnit: input.targetBusinessUnit ?? undefined,
			},
		});
	}

	recordInteraction(input: RecordInteractionInput) {
		const meta = {
			channel: input.channel,
			direction: input.direction,
			externalMessageId: input.externalMessageId ?? null,
			conversationId: input.conversationId ?? null,
			businessUnit: input.businessUnit ?? null,
			attachments: input.attachments,
		};
		const body: InteractionActivityPayload = {
			type: "NOTE",
			meta,
		};
		if (input.externalMessageId) {
			body.externalId = `${input.channel}:${input.externalMessageId}`;
		}
		if (input.subject != null) body.subject = input.subject;
		if (input.body != null) body.body = input.body;
		if (input.occurredAt != null) body.occurredAt = input.occurredAt;
		if (input.companyId != null) body.companyId = input.companyId;
		if (input.contactId != null) body.contactId = input.contactId;
		if (input.dealId != null) body.dealId = input.dealId;

		return this.request("/rest/activities", {
			method: "POST",
			body: jsonValue.parse(body),
		});
	}

	async listRecordInteractions(input: ListRecordInteractionsInput) {
		const timeline = z
			.object({
				entries: z.array(z.record(z.string(), z.json())),
				nextCursor: z.string().nullable(),
			})
			.parse(
				await this.request("/rest/activities", {
					query: {
						companyId: input.companyId ?? undefined,
						contactId: input.contactId ?? undefined,
						dealId: input.dealId ?? undefined,
						filter: "all",
						limit: String(input.limit),
					},
				}),
			);
		if (!input.channel) return timeline;
		return {
			...timeline,
			entries: timeline.entries.filter((entry) => {
				const meta = z.record(z.string(), z.json()).safeParse(entry.meta);
				return meta.success && meta.data.channel === input.channel;
			}),
		};
	}

	private async request(path: string, options: RequestOptions = {}) {
		const url = new URL(`${this.baseUrl}${path}`);
		for (const [key, value] of Object.entries(options.query ?? {})) {
			if (value !== undefined) url.searchParams.set(key, value);
		}

		const headers = new Headers({
			accept: "application/json",
			"x-api-key": this.apiKey,
		});
		if (options.authorization) {
			headers.set("authorization", options.authorization);
		}
		if (options.body !== undefined) {
			headers.set("content-type", "application/json");
		}

		const response = await fetch(url, {
			method: options.method ?? "GET",
			headers,
			body:
				options.body === undefined ? undefined : JSON.stringify(options.body),
			signal: AbortSignal.timeout(30_000),
		});

		const text = await response.text();
		let parsed: JsonValue = null;
		if (text) {
			try {
				parsed = jsonValue.parse(JSON.parse(text));
			} catch {
				parsed = text;
			}
		}

		if (!response.ok) {
			const detail = z.string().safeParse(parsed);
			const message = detail.success
				? detail.data
				: JSON.stringify(parsed ?? {});
			throw new Error(
				redactSecrets(
					`Comp CRM API ${response.status} ${response.statusText} at ${path}: ${message.slice(0, 2000)}`,
					[this.apiKey],
				),
			);
		}

		return parsed;
	}
}
