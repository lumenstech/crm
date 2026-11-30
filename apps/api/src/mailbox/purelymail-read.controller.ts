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
import { isOwnedMailboxExcluded } from "../config/mailbox-exclusion";
import type { RawBodyRequest } from "../create-app";
import { PARTWALL_ZOHO_IMAP, PURELYMAIL_IMAP } from "./purelymail-imap.config";
import {
	createPartwallZohoClient,
	createPurelymailClient,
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

@Controller("mailbox/purelymail")
export class PurelymailReadController {
	private active = false;

	constructor(
		private readonly config: ConfigService<EnvironmentVariables, true>,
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
		const mailbox = input.mailbox;
		if (
			isOwnedMailboxExcluded(session.user.id, PURELYMAIL_IMAP.source, mailbox)
		) {
			throw new ForbiddenException();
		}
		const passwordKey =
			mailbox === PURELYMAIL_IMAP.partwallMailbox
				? PARTWALL_ZOHO_IMAP.passwordKey
				: "PURELYMAIL_LUMENS_IMAP_PASSWORD";
		const password = this.config.get(passwordKey, { infer: true })?.trim();
		if (!password) {
			throw new ServiceUnavailableException("Mailbox is not configured.");
		}
		if (this.active) {
			throw new HttpException(
				"A mailbox read is in progress.",
				HttpStatus.TOO_MANY_REQUESTS,
			);
		}
		const client =
			mailbox === PARTWALL_ZOHO_IMAP.mailbox
				? createPartwallZohoClient(password)
				: createPurelymailClient(mailbox, password);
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
					return await this.search(client, uidValidity, input.query);
				}
				if (input.uidValidity !== uidValidity) {
					throw new ConflictException("Mailbox changed. Run the search again.");
				}
				return await this.read(client, input.uid);
			} finally {
				lock.release();
			}
		} catch (error) {
			if (error instanceof HttpException) throw error;
			throw new ServiceUnavailableException(
				"Mail provider could not read this folder.",
			);
		} finally {
			client.close();
			this.active = false;
		}
	}

	private async search(client: ImapFlow, uidValidity: string, query: string) {
		const since = new Date();
		since.setUTCDate(since.getUTCDate() - PURELYMAIL_IMAP.searchDays);
		const criteria = query
			? {
					since,
					or: [
						{ from: query },
						{ to: query },
						{ subject: query },
						{ body: query },
					],
				}
			: { since };
		const found = await client.search(criteria, { uid: true });
		if (!Array.isArray(found)) throw new Error("Search failed.");
		const newest = found.sort((left, right) => right - left);
		const uids = newest.slice(0, PURELYMAIL_IMAP.searchResultLimit);
		const messages = uids.length
			? await client.fetchAll(
					uids,
					{ envelope: true, internalDate: true },
					{ uid: true },
				)
			: [];
		return {
			uidValidity,
			messages: messages
				.sort((left, right) => right.uid - left.uid)
				.map(({ uid, envelope, internalDate }) => ({
					uid,
					subject: envelope?.subject || "(No subject)",
					from: formatAddresses(envelope?.from),
					to: formatAddresses(envelope?.to),
					date: envelope?.date ?? internalDate ?? null,
				})),
		};
	}

	private async read(client: ImapFlow, uid: number) {
		const message = await client.fetchOne(
			String(uid),
			{
				size: true,
				source: { maxLength: PURELYMAIL_IMAP.maxMessageBytes + 1 },
			},
			{ uid: true },
		);
		if (message === false || !message.source) {
			throw new NotFoundException("Message is no longer in this folder.");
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
		return {
			body: text.slice(0, PURELYMAIL_IMAP.bodyPreviewChars),
			truncated: text.length > PURELYMAIL_IMAP.bodyPreviewChars,
		};
	}
}

function parseRequest(body: Buffer | undefined): z.infer<typeof requestSchema> {
	try {
		return requestSchema.parse(JSON.parse(body?.toString("utf8") ?? ""));
	} catch {
		throw new BadRequestException("Invalid mailbox request.");
	}
}
