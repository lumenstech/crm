import { z } from "zod";
export const businessUnitKey = z.string().trim().min(1).max(96);

export const outreachMode = z.enum([
	"NEW_OUTREACH",
	"FOLLOW_UP",
	"RETRY_BOUNCED_ROUTE",
]);

export const outreachResolutionInput = z.object({
	companyId: z.string().trim().min(1).max(160).nullable().optional(),
	companyName: z.string().trim().min(1).max(320).nullable().optional(),
	domain: z.string().trim().max(320).nullable().optional(),
	contactId: z.string().trim().min(1).max(160).nullable().optional(),
	recipientEmail: z.string().email().max(320).nullable().optional(),
	targetBusinessUnit: businessUnitKey,
	outreachMode: outreachMode.default("NEW_OUTREACH"),
	senderIdentity: z.string().trim().max(320).nullable().optional(),
	campaignType: z.string().trim().max(160).nullable().optional(),
	purpose: z.string().trim().max(400).nullable().optional(),
	subject: z.string().trim().min(1).max(998),
	provider: z.string().trim().min(1).max(80).default("resend"),
	originalReservationId: z
		.string()
		.trim()
		.min(1)
		.max(160)
		.nullable()
		.optional(),
	approvedCrossBusinessContact: z.boolean().default(false),
	jobId: z.string().trim().min(1).max(160).nullable().optional(),
	metadata: z.record(z.string(), z.json()).nullable().optional(),
	notes: z.string().trim().max(4000).nullable().optional(),
});

export const preflightOutreachInput = outreachResolutionInput;
export const reserveOutreachInput = outreachResolutionInput.extend({
	idempotencyKey: z.string().trim().min(1).max(320).nullable().optional(),
});
export const finalizeOutreachInput = z.object({
	reservationId: z.string().trim().min(1).max(160),
	status: z.enum([
		"QUEUED",
		"SENT",
		"DELIVERED",
		"BOUNCED",
		"FAILED",
		"CANCELED",
	]),
	provider: z.string().trim().min(1).max(80).optional(),
	providerMessageId: z.string().trim().min(1).max(320).nullable().optional(),
	recipientEmail: z.string().email().max(320).nullable().optional(),
	queuedAt: z.string().datetime({ offset: true }).nullable().optional(),
	sentAt: z.string().datetime({ offset: true }).nullable().optional(),
	deliveredAt: z.string().datetime({ offset: true }).nullable().optional(),
	bouncedAt: z.string().datetime({ offset: true }).nullable().optional(),
	failedAt: z.string().datetime({ offset: true }).nullable().optional(),
	failureReason: z.string().trim().max(4000).nullable().optional(),
	metadata: z.record(z.string(), z.json()).nullable().optional(),
});
export const listCompanyOutreachHistoryInput = z.object({
	companyId: z.string().trim().min(1).max(160),
	targetBusinessUnit: businessUnitKey.nullable().optional(),
});
export type PreflightOutreachInput = z.infer<typeof preflightOutreachInput>;
export type ReserveOutreachInput = z.infer<typeof reserveOutreachInput>;
export type FinalizeOutreachInput = z.infer<typeof finalizeOutreachInput>;
export type ListCompanyOutreachHistoryInput = z.infer<
	typeof listCompanyOutreachHistoryInput
>;

export const searchCrmInput = z.object({
	q: z.string().trim().min(1).max(320),
});

export const mailboxFolder = z.enum(["inbox", "sent"]);
export const mailboxSearchInput = z.object({
	mailbox: z.string().trim().email().max(320),
	folder: mailboxFolder,
	query: z.string().trim().max(160).default(""),
	from: z.iso.datetime({ offset: true }).optional(),
	to: z.iso.datetime({ offset: true }).optional(),
	cursor: z
		.string()
		.regex(/^[1-9]\d{0,9}$/)
		.optional(),
	limit: z.number().int().min(1).max(50).default(20),
});
export const mailboxReadInput = z.object({
	mailbox: z.string().trim().email().max(320),
	folder: mailboxFolder,
	uid: z.number().int().positive().max(4_294_967_295),
	uidValidity: z.string().regex(/^[1-9]\d{0,9}$/),
});
export type MailboxSearchInput = z.infer<typeof mailboxSearchInput>;
export type MailboxReadInput = z.infer<typeof mailboxReadInput>;

export const signalPayloadValue = z.json();
export const jsonObject = z.record(z.string(), signalPayloadValue);
export type SignalPayloadValue = z.infer<typeof signalPayloadValue>;

export const ingestSignalInput = z.object({
	source: z.string().trim().min(1).max(96),
	sourceType: z.string().trim().min(1).max(160),
	sourceId: z.string().trim().min(1).max(320),
	sourceUrl: z.url().nullable().optional(),
	observedAt: z.iso.datetime({ offset: true }).nullable().optional(),
	entity: z.string().trim().min(1).max(320).nullable().optional(),
	signalScore: z.number().min(0).max(100).nullable().optional(),
	tags: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
	payload: z.record(z.string(), signalPayloadValue).default({}),
});

export const ingestLeadsInput = z.object({
	businessUnit: businessUnitKey,
	signals: z.array(ingestSignalInput).min(1).max(100),
});

export type IngestSignalInput = z.infer<typeof ingestSignalInput>;
export type IngestLeadsInput = z.infer<typeof ingestLeadsInput>;

export const reusableRecordType = z.enum(["company", "contact"]);

export const associateRecordWithBusinessUnitInput = z.object({
	recordType: reusableRecordType,
	recordId: z.string().trim().min(1),
	targetBusinessUnit: businessUnitKey,
	useCase: z.string().trim().min(1).max(240).nullable().optional(),
	notes: z.string().trim().max(2000).nullable().optional(),
});

export const listRecordBusinessUnitsInput = z.object({
	recordType: reusableRecordType,
	recordId: z.string().trim().min(1),
});

export const createBusinessUnitOpportunityInput = z.object({
	companyId: z.string().trim().min(1),
	contactId: z.string().trim().min(1).nullable().optional(),
	targetBusinessUnit: businessUnitKey,
	ownerId: z.string().trim().min(1).nullable().optional(),
	name: z.string().trim().min(1).max(240),
	useCase: z.string().trim().min(1).max(240).nullable().optional(),
	notes: z.string().trim().max(4000).nullable().optional(),
});

export type AssociateRecordWithBusinessUnitInput = z.infer<
	typeof associateRecordWithBusinessUnitInput
>;
export type ListRecordBusinessUnitsInput = z.infer<
	typeof listRecordBusinessUnitsInput
>;
export type CreateBusinessUnitOpportunityInput = z.infer<
	typeof createBusinessUnitOpportunityInput
>;

export const interactionChannel = z.enum([
	"whatsapp",
	"email",
	"sms",
	"phone",
	"web",
	"other",
]);
export const interactionDirection = z.enum(["inbound", "outbound", "internal"]);

export const recordInteractionInput = z
	.object({
		channel: interactionChannel,
		direction: interactionDirection,
		externalMessageId: z.string().trim().min(1).max(320).nullable().optional(),
		conversationId: z.string().trim().min(1).max(320).nullable().optional(),
		subject: z.string().trim().max(320).nullable().optional(),
		body: z.string().trim().max(12000).nullable().optional(),
		occurredAt: z.iso.datetime({ offset: true }).nullable().optional(),
		companyId: z.string().trim().min(1).nullable().optional(),
		contactId: z.string().trim().min(1).nullable().optional(),
		dealId: z.string().trim().min(1).nullable().optional(),
		businessUnit: businessUnitKey.nullable().optional(),
		attachments: z
			.array(
				z.object({
					id: z.string().trim().min(1).max(320).nullable().optional(),
					name: z.string().trim().min(1).max(500).nullable().optional(),
					mediaType: z.string().trim().min(1).max(160).nullable().optional(),
					url: z.url().nullable().optional(),
				}),
			)
			.max(20)
			.default([]),
	})
	.refine((input) => input.companyId || input.contactId || input.dealId, {
		message: "An interaction must reference a company, contact, or deal.",
	});

export const listRecordInteractionsInput = z
	.object({
		companyId: z.string().trim().min(1).nullable().optional(),
		contactId: z.string().trim().min(1).nullable().optional(),
		dealId: z.string().trim().min(1).nullable().optional(),
		channel: interactionChannel.nullable().optional(),
		limit: z.number().int().min(1).max(100).default(30),
	})
	.refine((input) => input.companyId || input.contactId || input.dealId, {
		message: "A timeline must reference a company, contact, or deal.",
	});

export type RecordInteractionInput = z.infer<typeof recordInteractionInput>;
export type ListRecordInteractionsInput = z.infer<
	typeof listRecordInteractionsInput
>;

const sellbirdText = z.string().trim().max(2000).default("");
export const sellbirdProspect = z.object({
	email: z.string().trim().max(320),
	first_name: sellbirdText,
	last_name: sellbirdText,
	company_name: sellbirdText,
	title: sellbirdText,
	website: sellbirdText,
	linkedin_url: sellbirdText,
	industry: sellbirdText,
	personalization: z.string().max(8000).default(""),
	email_status: sellbirdText,
	score: z
		.union([z.string().trim().max(2000), z.number().finite()])
		.transform(String)
		.default(""),
	seniority: sellbirdText,
	source: sellbirdText,
	status: sellbirdText,
	created_at: sellbirdText,
});
export const sellbirdProspectImportInput = z.object({
	businessUnit: businessUnitKey,
	prospects: z.array(sellbirdProspect).min(1).max(100),
	dryRun: z.boolean().default(true),
});
export type SellbirdProspectImportInput = z.infer<
	typeof sellbirdProspectImportInput
>;

export const historicalEmailSource = z.enum(["gmail", "outlook", "purelymail"]);
const historicalEmailParticipant = z
	.object({
		email: z
			.string()
			.email()
			.max(320)
			.transform((value) => value.toLowerCase()),
		name: z.string().trim().max(320).nullable(),
	})
	.strict();
const historicalEmailRecipient = historicalEmailParticipant.extend({
	kind: z.enum(["to", "cc"]),
});
export const historicalEmailImportInput = z
	.object({
		source: historicalEmailSource,
		mailbox: z
			.string()
			.email()
			.max(320)
			.transform((value) => value.toLowerCase()),
		providerMessageId: z.string().trim().min(1).max(320),
		providerThreadId: z.string().trim().min(1).max(320),
		rfcMessageId: z.string().trim().min(1).max(500),
		rootMessageId: z.string().trim().min(1).max(500),
		subject: z.string().trim().max(998).nullable(),
		body: z.string().max(200_000),
		from: historicalEmailParticipant,
		recipients: z.array(historicalEmailRecipient).min(1).max(100),
		sentAt: z.iso.datetime({ offset: true }),
		outlookWebLink: z.url().max(2_000).nullable().optional(),
	})
	.strict();
export type HistoricalEmailImportInput = z.infer<
	typeof historicalEmailImportInput
>;
