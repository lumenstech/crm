import { auth } from "@crm/auth";
import {
	BadRequestException,
	ConflictException,
	Controller,
	ForbiddenException,
	Header,
	HttpCode,
	HttpException,
	HttpStatus,
	NotFoundException,
	Post,
	Req,
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { z } from "zod";
import type { EnvironmentVariables } from "../config/env.validation";
import {
	isMailboxExcluded,
	isOwnedMailboxExcluded,
} from "../config/mailbox-exclusion";
import type { RawBodyRequest } from "../create-app";
import { McpMailboxAuthService } from "./mcp-mailbox-auth.service";
import { isDannyMcpMailboxIdentity } from "./mcp-mailbox-policy";
import { PURELYMAIL_ACCOUNTS, PURELYMAIL_IMAP } from "./purelymail-imap.config";
import {
	createMailboxImapClient,
	discoverSentFolder,
} from "./purelymail-imap.service";

const folder = z.enum(["inbox", "sent"]);
const readableMailbox = z
	.enum([PURELYMAIL_IMAP.lumensMailbox, PURELYMAIL_IMAP.partwallMailbox])
	.default(PURELYMAIL_IMAP.lumensMailbox);
const requestSchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("search"),
		mailbox: readableMailbox,
		folder,
		query: z.string().trim().max(160),
	}),
	z.object({
		action: z.literal("read"),
		mailbox: readableMailbox,
		folder,
		uid: z.number().int().positive().max(4_294_967_295),
		uidValidity: z.string().regex(/^[1-9]\d{0,9}$/),
	}),
]);

const mcpRequestSchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("search"),
		mailbox: z.string().trim().email().max(320),
		folder,
		query: z.string().trim().max(160).default(""),
		from: z.iso.datetime({ offset: true }).optional(),
		to: z.iso.datetime({ offset: true }).optional(),
		cursor: z
			.string()
			.regex(/^[1-9]\d{0,9}$/)
			.transform(Number)
			.optional(),
		limit: z.number().int().min(1).max(50).default(20),
	}),
	z.object({
		action: z.literal("read"),
		mailbox: z.string().trim().email().max(320),
		folder,
		uid: z.number().int().positive().max(4_294_967_295),
		uidValidity: z.string().regex(/^[1-9]\d{0,9}$/),
	}),
]);

type MobileRequest = z.infer<typeof requestSchema>;
type McpRequest = z.infer<typeof mcpRequestSchema>;

type SearchOptions = {
	query: string;
	from?: string;
	to?: string;
	cursor?: number;
	limit: number;
	enforceRecentWindow?: boolean;
};

type MailboxMessage = {
	uid: number;
	subject: string;
	from: string;
	to: string;
	date: string | null;
	internalDate: Date | null;
};

function formatAddresses(
	addresses?: { name?: string; address?: string }[],
): string {
	return (
		addresses
			?.map(({ name, address }) =>
				name && address ? `${name} <${address}>` : (address ?? name ?? ""),
			)
			.filter(Boolean)
			.join(", ") ?? ""
	);
}

function parseRequest(body: Buffer | undefined): MobileRequest {
	try {
		return requestSchema.parse(JSON.parse(body?.toString("utf8") ?? ""));
	} catch {
		throw new BadRequestException("Invalid mailbox request.");
	}
}

function parseMcpRequest(body: Buffer | undefined): McpRequest {
	try {
		return mcpRequestSchema.parse(JSON.parse(body?.toString("utf8") ?? ""));
	} catch {
		throw new BadRequestException("Invalid MCP mailbox request.");
	}
}

function boundedSearchWindow(options: SearchOptions) {
	const now = new Date();
	const earliest = new Date(now);
	earliest.setUTCDate(earliest.getUTCDate() - PURELYMAIL_IMAP.searchDays);
	const from = options.from ? new Date(options.from) : earliest;
	const to = options.to ? new Date(options.to) : now;
	if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
		throw new BadRequestException("Invalid mailbox date range.");
	}
	const boundedFrom = from < earliest ? earliest : from;
	const boundedTo = to > now ? now : to;
	if (boundedFrom > boundedTo) {
		throw new BadRequestException("Invalid mailbox date range.");
	}
	return { from: boundedFrom, to: boundedTo };
}

function imapDateStart(value: Date): Date {
	return new Date(
		Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
	);
}

function imapDateAfter(value: Date): Date {
	const result = imapDateStart(value);
	result.setUTCDate(result.getUTCDate() + 1);
	return result;
}

function normaliseDate(value: string | Date | null | undefined): Date | null {
	if (value instanceof Date) return value;
	const text = z.string().safeParse(value);
	if (!text.success) return null;
	const parsed = new Date(text.data);
	return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function displayDate(value: string | Date | undefined, fallback: Date | null) {
	return value instanceof Date
		? value.toISOString()
		: (value ?? fallback?.toISOString() ?? null);
}

function isWithinWindow(
	message: MailboxMessage,
	from: Date,
	to: Date,
): boolean {
	if (!message.internalDate) return false;
	return message.internalDate >= from && message.internalDate <= to;
}

@Controller("mailbox/purelymail")
export class PurelymailReadController {
	private active = false;

	constructor(
		private readonly config: ConfigService<EnvironmentVariables, true>,
		private readonly mcpAuth: McpMailboxAuthService,
	) {}

	@AllowAnonymous()
	@Header("Cache-Control", "private, no-store")
	@HttpCode(200)
	@Post()
	async execute(@Req() request: RawBodyRequest) {
		const cookie = request.headers.cookie;
		const session = cookie
			? await auth.api.getSession({ headers: new Headers({ cookie }) })
			: null;
		if (!session) throw new UnauthorizedException();
		if (session.user.email.toLowerCase() !== PURELYMAIL_IMAP.lumensMailbox) {
			throw new ForbiddenException();
		}
		const input = parseRequest(request.rawBody);
		if (
			isOwnedMailboxExcluded(
				session.user.id,
				PURELYMAIL_IMAP.source,
				input.mailbox,
			)
		) {
			throw new ForbiddenException();
		}
		return this.readMailbox(input, {
			query: input.action === "search" ? input.query : "",
			limit: PURELYMAIL_IMAP.searchResultLimit,
		});
	}

	@AllowAnonymous()
	@Header("Cache-Control", "private, no-store")
	@HttpCode(200)
	@Post("mcp")
	async executeMcp(@Req() request: RawBodyRequest) {
		const identity = await this.mcpAuth.requireDanny(request);
		const input = parseMcpRequest(request.rawBody);
		if (
			!isDannyMcpMailboxIdentity({
				email: identity.email,
				mailbox: input.mailbox,
			}) ||
			isMailboxExcluded(identity.userId, PURELYMAIL_IMAP.source, input.mailbox)
		) {
			throw new ForbiddenException();
		}
		return this.readMailbox(input, {
			query: input.action === "search" ? input.query : "",
			from: input.action === "search" ? input.from : undefined,
			to: input.action === "search" ? input.to : undefined,
			cursor: input.action === "search" ? input.cursor : undefined,
			limit: input.action === "search" ? input.limit : 1,
			enforceRecentWindow: true,
		});
	}

	private async readMailbox(
		input: MobileRequest | McpRequest,
		options: SearchOptions,
	) {
		const account = PURELYMAIL_ACCOUNTS.find(
			(candidate) => candidate.mailbox === input.mailbox.toLowerCase(),
		);
		if (!account) throw new BadRequestException("Unknown mailbox.");
		const password = this.config
			.get(account.passwordKey, { infer: true })
			?.trim();
		if (!password) {
			throw new ServiceUnavailableException("This mailbox is not configured.");
		}
		if (this.active) {
			throw new HttpException(
				"A mailbox read is in progress.",
				HttpStatus.TOO_MANY_REQUESTS,
			);
		}
		const client = createMailboxImapClient(account, password);
		this.active = true;
		try {
			await client.connect();
			const path =
				input.folder === "sent"
					? await discoverSentFolder(client)
					: PURELYMAIL_IMAP.inbox;
			const lock = await client.getMailboxLock(path, { readOnly: true });
			try {
				if (!client.mailbox) throw new Error("Folder unavailable.");
				const uidValidity = client.mailbox.uidValidity.toString();
				if (input.action === "search") {
					return await this.search(client, uidValidity, options);
				}
				if (input.uidValidity !== uidValidity) {
					throw new ConflictException("Mailbox changed. Run the search again.");
				}
				return await this.read(
					client,
					input.uid,
					uidValidity,
					options.enforceRecentWindow === true,
				);
			} finally {
				lock.release();
			}
		} catch (error) {
			if (error instanceof HttpException) throw error;
			throw new ServiceUnavailableException(
				"The mail server could not read this folder.",
			);
		} finally {
			client.close();
			this.active = false;
		}
	}

	private async search(
		client: ImapFlow,
		uidValidity: string,
		options: SearchOptions,
	) {
		const { from, to } = boundedSearchWindow(options);
		const criteria = options.query
			? {
					since: imapDateStart(from),
					before: imapDateAfter(to),
					or: [
						{ from: options.query },
						{ to: options.query },
						{ subject: options.query },
						{ body: options.query },
					],
				}
			: { since: imapDateStart(from), before: imapDateAfter(to) };
		const found = await client.search(criteria, { uid: true });
		if (!Array.isArray(found)) throw new Error("Search failed.");
		const ordered = found
			.sort((left, right) => right - left)
			.filter((uid) => options.cursor === undefined || uid < options.cursor);

		const matches: MailboxMessage[] = [];
		let offset = 0;
		const fetchBatchSize = Math.max(options.limit * 2, 20);
		while (offset < ordered.length && matches.length <= options.limit) {
			const batchUids = ordered.slice(offset, offset + fetchBatchSize);
			const batch = batchUids.length
				? await client.fetchAll(
						batchUids,
						{ envelope: true, internalDate: true },
						{ uid: true },
					)
				: [];
			for (const message of batch) {
				const internalDate = normaliseDate(message.internalDate);
				const envelope = message.envelope;
				const candidate: MailboxMessage = {
					uid: message.uid,
					subject: envelope?.subject || "(No subject)",
					from: formatAddresses(envelope?.from),
					to: formatAddresses(envelope?.to),
					date: displayDate(envelope?.date, internalDate),
					internalDate,
				};
				if (isWithinWindow(candidate, from, to)) matches.push(candidate);
			}
			offset += batchUids.length;
		}

		matches.sort((left, right) => right.uid - left.uid);
		const page = matches.slice(0, options.limit);
		return {
			uidValidity,
			messages: page.map(({ uid, subject, from, to, date }) => ({
				uid,
				subject,
				from,
				to,
				date,
			})),
			nextCursor:
				matches.length > options.limit && page.at(-1)
					? String(page.at(-1)?.uid)
					: null,
		};
	}

	private async read(
		client: ImapFlow,
		uid: number,
		uidValidity: string,
		enforceRecentWindow: boolean,
	) {
		const message = await client.fetchOne(
			String(uid),
			{
				envelope: true,
				internalDate: true,
				size: true,
				source: { maxLength: PURELYMAIL_IMAP.maxMessageBytes + 1 },
			},
			{ uid: true },
		);
		if (message === false || !message.source) {
			throw new NotFoundException("Message is no longer in this folder.");
		}
		const recentWindow = enforceRecentWindow
			? boundedSearchWindow({ query: "", limit: 1 })
			: null;
		const internalDate = normaliseDate(message.internalDate);
		if (
			recentWindow &&
			(!internalDate ||
				internalDate < recentWindow.from ||
				internalDate > recentWindow.to)
		) {
			throw new NotFoundException(
				"Message is outside the recent mailbox window.",
			);
		}
		if (
			(message.size ?? message.source.length) > PURELYMAIL_IMAP.maxMessageBytes
		) {
			throw new BadRequestException("Message is too large to preview.");
		}
		const parsed = await simpleParser(message.source, {
			skipImageLinks: true,
			skipTextToHtml: true,
			maxHtmlLengthToParse: PURELYMAIL_IMAP.maxMessageBytes,
		});
		const text = parsed.text?.trim() ?? "";
		const envelope = message.envelope;
		return {
			uid,
			uidValidity,
			subject: envelope?.subject || "(No subject)",
			from: formatAddresses(envelope?.from),
			to: formatAddresses(envelope?.to),
			date: displayDate(envelope?.date, internalDate),
			body: text.slice(0, PURELYMAIL_IMAP.bodyPreviewChars),
			truncated: text.length > PURELYMAIL_IMAP.bodyPreviewChars,
		};
	}
}
