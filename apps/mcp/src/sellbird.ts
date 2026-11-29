import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { CrmClient } from "./crmClient";
import type {
	IngestSignalInput,
	SellbirdProspectImportInput,
	SignalPayloadValue,
} from "./schemas";

const SIGNATURE_WINDOW_MS = 300_000;
const email = z.string().trim().email().max(320);
const excludedStatuses = new Set([
	"opted_out",
	"unsubscribed",
	"bounced",
	"do_not_contact",
	"blocked",
	"spam_complaint",
]);
const sellbirdPerson = z.object({
	id: z.string().max(160).optional(),
	email: z
		.union([email, z.literal("")])
		.nullable()
		.optional(),
	name: z.string().max(320).nullable().optional(),
	company: z.string().max(320).nullable().optional(),
	stage: z.string().max(160).nullable().optional(),
	source: z.string().max(160).nullable().optional(),
});
const sellbirdEvent = z.object({
	id: z.string().trim().min(1).max(160),
	type: z.enum([
		"test.ping",
		"lead.created",
		"reply.received",
		"meeting.booked",
		"stage.changed",
	]),
	created_at: z.string().max(80).optional(),
	data: z
		.object({
			person: sellbirdPerson.optional(),
			intent: z.string().max(160).optional(),
			conversation_id: z.string().max(320).optional(),
			needs_you: z.boolean().optional(),
			from: z.string().max(160).optional(),
			to: z.string().max(160).optional(),
			meeting: z
				.object({ starts_at: z.string().max(80).nullable().optional() })
				.optional(),
		})
		.optional(),
});

const ingestReceipt = z.object({
	project: z.string(),
	accepted: z.number().int().nonnegative(),
	failed: z.number().int().nonnegative(),
	items: z.array(
		z.object({
			sourceId: z.string(),
			status: z.enum(["accepted", "failed"]),
			deduplicated: z.boolean(),
		}),
	),
});

function confirmIngestReceipt(
	receipt: SignalPayloadValue,
	expectedSourceIds: string[],
	expectedBusinessUnit: string,
) {
	const parsed = ingestReceipt.safeParse(receipt);
	if (!parsed.success) {
		throw new Error("COMP CRM did not return a valid ingestion receipt.");
	}
	const value = parsed.data;
	const expected = new Set(expectedSourceIds);
	if (
		value.project !== expectedBusinessUnit ||
		value.failed !== 0 ||
		value.accepted !== expected.size ||
		value.items.length !== expected.size ||
		value.items.some(
			(row) => row.status !== "accepted" || !expected.has(row.sourceId),
		) ||
		new Set(value.items.map((row) => row.sourceId)).size !== expected.size
	) {
		throw new Error("COMP CRM rejected one or more Sellbird source signals.");
	}
	return value;
}

export type SellbirdWebhookHeaders = {
	signature: string | undefined;
	event: string | undefined;
	delivery: string | undefined;
};

export function verifySellbirdSignature(
	body: Buffer,
	header: string | undefined,
	secret: string,
	now = Date.now(),
): boolean {
	if (!secret || !header) return false;
	const match = /^t=(\d{10}),v1=([a-f0-9]{64})$/i.exec(header.trim());
	if (!match) return false;
	const seconds = Number(match[1]);
	if (
		!Number.isSafeInteger(seconds) ||
		Math.abs(now - seconds * 1000) > SIGNATURE_WINDOW_MS
	)
		return false;
	const supplied = Buffer.from(match[2] ?? "", "hex");
	const expected = createHmac("sha256", secret)
		.update(String(seconds))
		.update(".")
		.update(body)
		.digest();
	return (
		supplied.length === expected.length && timingSafeEqual(supplied, expected)
	);
}

function observedAt(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const withZone = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`;
	const time = Date.parse(withZone);
	return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function externalUrl(value: string | undefined): string | null {
	if (!value) return null;
	try {
		const url = new URL(value);
		if (
			!["https:", "http:"].includes(url.protocol) ||
			url.username ||
			url.password
		)
			return null;
		return url.toString();
	} catch {
		return null;
	}
}

export function prepareSellbirdProspects(input: SellbirdProspectImportInput) {
	const signals: IngestSignalInput[] = [];
	const skipped = {
		unverified: 0,
		optedOut: 0,
		invalidEmail: 0,
		missingCompany: 0,
		duplicate: 0,
	};
	const seen = new Set<string>();
	for (const row of input.prospects) {
		const address = row.email.trim().toLowerCase();
		if (!email.safeParse(address).success) {
			skipped.invalidEmail += 1;
			continue;
		}
		if (row.email_status.toLowerCase() !== "verified") {
			skipped.unverified += 1;
			continue;
		}
		if (excludedStatuses.has(row.status.toLowerCase())) {
			skipped.optedOut += 1;
			continue;
		}
		if (!row.company_name.trim()) {
			skipped.missingCompany += 1;
			continue;
		}
		if (seen.has(address)) {
			skipped.duplicate += 1;
			continue;
		}
		seen.add(address);
		const url = externalUrl(row.website);
		const scoreValue = Number(row.score);
		const score =
			row.score.trim() !== "" &&
			Number.isFinite(scoreValue) &&
			scoreValue >= 0 &&
			scoreValue <= 100
				? scoreValue
				: null;
		signals.push({
			source: "sellbird",
			sourceType: "prospect",
			sourceId: `prospect:${createHash("sha256").update(address).digest("hex")}`,
			sourceUrl: url,
			observedAt: observedAt(row.created_at),
			entity: row.company_name.trim(),
			signalScore: score,
			tags: ["sellbird", "verified", "review-required"],
			payload: {
				company: row.company_name.trim(),
				domain: url
					? new URL(url).hostname.toLowerCase().replace(/^www\./, "")
					: null,
				website: url,
				email: address,
				firstName: row.first_name.trim() || null,
				lastName: row.last_name.trim() || null,
				title: row.title.trim() || null,
				linkedinUrl: externalUrl(row.linkedin_url),
				industry: row.industry.trim() || null,
				seniority: row.seniority.trim() || null,
				origin: row.source.trim() || null,
				sellbirdStatus: row.status.trim() || null,
				emailStatus: "verified",
				requiresHumanReview: true,
				sendApproved: false,
			},
		});
	}
	return { signals, skipped };
}

export async function importSellbirdProspects(
	input: SellbirdProspectImportInput,
	client: Pick<CrmClient, "ingestSignals">,
) {
	const prepared = prepareSellbirdProspects(input);
	if (input.dryRun || prepared.signals.length === 0) {
		return {
			dryRun: input.dryRun,
			businessUnit: input.businessUnit,
			prepared: prepared.signals.length,
			skipped: prepared.skipped,
			result: null,
		};
	}
	const result = await client.ingestSignals({
		businessUnit: input.businessUnit,
		signals: prepared.signals,
	});
	confirmIngestReceipt(
		result,
		prepared.signals.map((item) => item.sourceId),
		input.businessUnit,
	);
	return {
		dryRun: false,
		businessUnit: input.businessUnit,
		prepared: prepared.signals.length,
		skipped: prepared.skipped,
		result,
	};
}

export async function handleSellbirdWebhook(
	body: Buffer,
	headers: SellbirdWebhookHeaders,
	client: Pick<CrmClient, "ingestSignal">,
	config: { secret: string; businessUnit: string },
	now = Date.now(),
) {
	if (!verifySellbirdSignature(body, headers.signature, config.secret, now)) {
		return { status: 401, body: { error: "unauthorized" } };
	}
	let raw: unknown;
	try {
		raw = JSON.parse(body.toString("utf8"));
	} catch {
		return { status: 400, body: { error: "invalid_event" } };
	}
	const parsed = sellbirdEvent.safeParse(raw);
	if (!parsed.success) return { status: 400, body: { error: "invalid_event" } };
	const item = parsed.data;
	if (headers.event !== item.type || headers.delivery !== item.id) {
		return { status: 400, body: { error: "invalid_event_headers" } };
	}
	if (item.type === "test.ping") {
		return { status: 200, body: { ok: true, test: true } };
	}
	const person = item.data?.person;
	if (!person) return { status: 400, body: { error: "invalid_person" } };
	const details: IngestSignalInput["payload"] =
		item.type === "reply.received"
			? {
					replyIntent: item.data?.intent ?? null,
					conversationId: item.data?.conversation_id ?? null,
					needsHuman: item.data?.needs_you ?? true,
					replyTextStored: false,
				}
			: item.type === "meeting.booked"
				? { meetingStartsAt: item.data?.meeting?.starts_at ?? null }
				: item.type === "stage.changed"
					? {
							fromStage: item.data?.from ?? null,
							toStage: item.data?.to ?? null,
						}
					: {};
	const signal: IngestSignalInput = {
		source: "sellbird",
		sourceType: item.type,
		sourceId: item.id,
		observedAt: observedAt(item.created_at),
		entity: person.company?.trim() || undefined,
		tags: ["sellbird", "human-review", item.type],
		payload: {
			personId: person.id ?? null,
			email: person.email?.toLowerCase() || null,
			personName: person.name ?? null,
			company: person.company ?? null,
			stage: person.stage ?? null,
			personSource: person.source ?? null,
			requiresHumanReview: true,
			contentUntrusted: true,
			sendApproved: false,
			...details,
		},
	};
	const receipt = await client.ingestSignal({
		businessUnit: config.businessUnit,
		signal,
	});
	const confirmed = confirmIngestReceipt(
		receipt,
		[signal.sourceId],
		config.businessUnit,
	);
	return {
		status: 200,
		body: {
			ok: true,
			type: item.type,
			id: item.id,
			deduplicated: confirmed.items[0]?.deduplicated ?? false,
		},
	};
}
