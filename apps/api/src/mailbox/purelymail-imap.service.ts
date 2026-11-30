import { type Db, GoogleSyncStatus } from "@crm/db";
import {
	Injectable,
	Logger,
	type OnApplicationShutdown,
	type OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { type FetchMessageObject, ImapFlow } from "imapflow";
import {
	type AddressObject,
	type EmailAddress,
	simpleParser,
} from "mailparser";
import { BusinessUnitsService } from "../business-units/business-units.service";
import type { EnvironmentVariables } from "../config/env.validation";
import { InjectDatabase } from "../database/database.constants";
import { normaliseMessageId, rootMessageIdFrom } from "./message-text";
import { type Participant, parseAddress } from "./participants";
import {
	purelymailImapMessageId,
	purelymailProviderThreadId,
} from "./purelymail-identity";
import {
	PARTWALL_ZOHO_IMAP,
	PURELYMAIL_ACCOUNTS,
	PURELYMAIL_IMAP,
	type PurelymailAccount,
} from "./purelymail-imap.config";
import {
	currentPurelymailUid,
	type PurelymailCursor,
	type PurelymailFolderCursors,
	readPurelymailMailboxCursors,
	selectPurelymailUids,
} from "./purelymail-imap.cursor";
import { SyncStateService } from "./sync-state.service";
import {
	type IncomingMessage,
	type ThreadWriteResult,
	ThreadWriterService,
} from "./thread-writer.service";

type FolderKind = "sent" | "inbox";
type ConfiguredAccount = PurelymailAccount & { password: string };

export type PurelymailMessageEvidence = {
	mailbox: string;
	folder: string;
	uidValidity: string;
	uid: number;
	messageId: string;
	messageDate: string;
	status: ThreadWriteResult["status"];
	activityId?: string | null;
	dispositionId?: string;
};

export type PurelymailPollSummary = {
	status: "disabled" | "ok" | "failed";
	mailbox: string;
	businessUnit: { id: string; key: string; name: string } | null;
	folder: string | null;
	uidValidity: string | null;
	attempted: number;
	processed: number;
	unresolved: number;
	duplicates: number;
	failed: number;
	evidence: PurelymailMessageEvidence[];
};

@Injectable()
export class PurelymailImapService
	implements OnModuleInit, OnApplicationShutdown
{
	private readonly logger = new Logger(PurelymailImapService.name);
	private readonly accounts: ConfiguredAccount[];
	private readonly userEmail: string | undefined;
	private active: Promise<PurelymailPollSummary> | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;

	constructor(
		config: ConfigService<EnvironmentVariables, true>,
		@InjectDatabase() private readonly db: Db,
		private readonly state: SyncStateService,
		private readonly writer: ThreadWriterService,
		private readonly businessUnits: BusinessUnitsService,
	) {
		this.userEmail = config
			.get("PURELYMAIL_SYNC_USER_EMAIL", { infer: true })
			?.trim()
			.toLowerCase();
		this.accounts = PURELYMAIL_ACCOUNTS.flatMap((account) => {
			const password = config.get(account.passwordKey, { infer: true })?.trim();
			return password ? [{ ...account, password }] : [];
		});
	}

	onModuleInit(): void {
		if (this.accounts.length === 0 || !this.userEmail) {
			this.logger.log({
				message: "Purelymail IMAP synchronization disabled",
				mailbox: PURELYMAIL_IMAP.mailbox,
			});
			return;
		}

		void this.pollAndLog();
		this.timer = setInterval(
			() => void this.pollAndLog(),
			PURELYMAIL_IMAP.pollIntervalMs,
		);
	}

	async onApplicationShutdown(): Promise<void> {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		if (this.active) await this.active;
	}

	poll(): Promise<PurelymailPollSummary> {
		if (this.accounts.length === 0) {
			return Promise.resolve(emptySummary("disabled"));
		}
		if (this.active) return this.active;
		this.active = this.run().finally(() => {
			this.active = null;
		});
		return this.active;
	}

	private async pollAndLog(): Promise<void> {
		const summary = await this.poll().catch(() => emptySummary("failed"));
		this.logger.log({
			message: "Purelymail IMAP synchronization",
			status: summary.status,
			mailbox: summary.mailbox,
			folder: summary.folder,
			uidValidity: summary.uidValidity,
			attempted: summary.attempted,
			processed: summary.processed,
			unresolved: summary.unresolved,
			duplicates: summary.duplicates,
			failed: summary.failed,
		});
	}

	private async run(): Promise<PurelymailPollSummary> {
		const summary = emptySummary("ok", this.accounts[0]?.mailbox);
		const user = this.userEmail
			? await this.db.user.findUnique({
					where: { email: this.userEmail },
					select: { id: true },
				})
			: null;
		if (!user) {
			summary.status = "failed";
			summary.failed += 1;
			return summary;
		}

		const units = await this.businessUnits.list();
		const row = await this.state.ensure(user.id, PURELYMAIL_IMAP.source, {
			autoCreate: false,
		});
		const cursors = readPurelymailMailboxCursors(row.cursor);
		const context = await this.writer.context();
		const mailboxContext = {
			...context,
			ourAddresses: new Set([
				...context.ourAddresses,
				...PURELYMAIL_ACCOUNTS.map((account) => account.mailbox),
			]),
		};

		for (const account of this.accounts) {
			const unit = units.find(
				(candidate) => candidate.key === account.businessUnit,
			);
			if (
				!unit ||
				(account.mailbox === PURELYMAIL_IMAP.lumensMailbox &&
					this.userEmail !== account.mailbox)
			) {
				this.accountFailed(account, summary);
				continue;
			}
			if (account.mailbox === summary.mailbox) {
				summary.businessUnit = { id: unit.id, key: unit.key, name: unit.name };
			}
			const progress = cursors[account.mailbox] ?? { sent: null, inbox: null };
			cursors[account.mailbox] = progress;
			try {
				await this.syncAccount(account, progress, row, mailboxContext, summary);
			} catch {
				this.accountFailed(account, summary);
			}
		}

		await this.state.settle(row.id, {
			cursor: JSON.stringify(cursors),
			status:
				summary.status === "ok"
					? GoogleSyncStatus.IDLE
					: GoogleSyncStatus.FAILED,
			lastError:
				summary.status === "failed" ? "Purelymail mailbox sync failed." : null,
		});
		return summary;
	}

	private accountFailed(
		account: PurelymailAccount,
		summary: PurelymailPollSummary,
	): void {
		summary.status = "failed";
		summary.failed += 1;
		this.logger.warn({
			message: "Purelymail mailbox sync failed",
			mailbox: account.mailbox,
		});
	}

	private async syncAccount(
		account: ConfiguredAccount,
		progress: PurelymailFolderCursors,
		row: Awaited<ReturnType<SyncStateService["ensure"]>>,
		context: Awaited<ReturnType<ThreadWriterService["context"]>>,
		summary: PurelymailPollSummary,
	): Promise<void> {
		const client = createPurelymailClient(account.mailbox, account.password);

		try {
			await client.connect();
			const folder = await discoverSentFolder(client);
			if (account.mailbox === summary.mailbox) summary.folder = folder;
			progress.sent = await this.syncFolder(
				client,
				account,
				folder,
				"sent",
				progress.sent,
				row,
				context,
				summary,
			);
			progress.inbox = await this.syncFolder(
				client,
				account,
				PURELYMAIL_IMAP.inbox,
				"inbox",
				progress.inbox,
				row,
				context,
				summary,
			);
		} finally {
			if (client.usable) {
				await client.logout().catch(() => client.close());
			} else {
				client.close();
			}
		}
	}

	private async syncFolder(
		client: ImapFlow,
		account: PurelymailAccount,
		folder: string,
		kind: FolderKind,
		cursor: PurelymailCursor | null,
		row: Awaited<ReturnType<SyncStateService["ensure"]>>,
		context: Awaited<ReturnType<ThreadWriterService["context"]>>,
		summary: PurelymailPollSummary,
	): Promise<PurelymailCursor> {
		const lock = await client.getMailboxLock(folder, { readOnly: true });
		try {
			if (!client.mailbox)
				throw new Error("Purelymail did not select a folder.");
			const uidValidity = client.mailbox.uidValidity.toString();
			if (kind === "sent" && account.mailbox === summary.mailbox) {
				summary.uidValidity = uidValidity;
			}
			const position = { folder, uidValidity };
			const lastUid = currentPurelymailUid(cursor, position);
			const found = await client.search(
				{ uid: `${lastUid + 1}:*` },
				{ uid: true },
			);
			if (!Array.isArray(found))
				throw new Error("Purelymail UID search failed.");
			const uids = selectPurelymailUids(found, lastUid);
			if (uids.length === 0) return { ...position, uid: lastUid };

			const messages = await client.fetchAll(
				uids,
				{
					uid: true,
					internalDate: true,
					size: true,
					source: { maxLength: PURELYMAIL_IMAP.maxMessageBytes + 1 },
				},
				{ uid: true },
			);
			for (const message of messages) {
				await this.processMessage(
					message,
					account,
					{ ...position, kind },
					row,
					context,
					summary,
				);
			}
			return { ...position, uid: uids.at(-1) ?? lastUid };
		} finally {
			lock.release();
		}
	}

	private async processMessage(
		message: FetchMessageObject,
		account: PurelymailAccount,
		position: Omit<PurelymailCursor, "uid"> & { kind: FolderKind },
		row: Awaited<ReturnType<SyncStateService["ensure"]>>,
		context: Awaited<ReturnType<ThreadWriterService["context"]>>,
		summary: PurelymailPollSummary,
	): Promise<void> {
		const { folder, uidValidity, kind } = position;
		summary.attempted += 1;
		if (
			!message.source ||
			(message.size ?? message.source.length) > PURELYMAIL_IMAP.maxMessageBytes
		) {
			summary.failed += 1;
			return;
		}
		let incoming: IncomingMessage;
		try {
			incoming = await parseIncomingMessage(
				message.source,
				message.uid,
				uidValidity,
				message.internalDate,
				kind,
				account.mailbox,
			);
		} catch (error) {
			if (!(error instanceof MissingPurelymailSender)) throw error;
			summary.failed += 1;
			return;
		}
		const providerMessageId = purelymailImapMessageId({
			mailbox: account.mailbox,
			folder,
			uidValidity,
			uid: message.uid,
		});
		const legacySent =
			account.mailbox === PURELYMAIL_IMAP.mailbox && kind === "sent";
		const result = await this.writer.storeDetailed(
			legacySent ? row : { userId: row.userId, autoCreate: false },
			{
				mailbox: account.mailbox,
				origin: PURELYMAIL_IMAP.source,
				providerThreadId: purelymailProviderThreadId(incoming.rootId),
				skipCommandIngest: !legacySent,
				matchParticipants: kind === "inbox" ? [incoming.from] : undefined,
			},
			{ ...incoming, purelymailMessageId: providerMessageId },
			context,
		);
		const evidence: PurelymailMessageEvidence = {
			mailbox: account.mailbox,
			folder,
			uidValidity,
			uid: message.uid,
			messageId: incoming.rfcMessageId,
			messageDate: incoming.sentAt.toISOString(),
			status: result.status,
			activityId: "activityId" in result ? result.activityId : undefined,
		};
		if (result.status === "stored") summary.processed += 1;
		if (result.status === "duplicate") summary.duplicates += 1;
		if (result.status === "unresolved") {
			summary.unresolved += 1;
			const disposition = await this.db.mailboxSyncDisposition.upsert({
				where: {
					source_rfcMessageId: {
						source: PURELYMAIL_IMAP.source,
						rfcMessageId: incoming.rfcMessageId,
					},
				},
				create: {
					source: PURELYMAIL_IMAP.source,
					mailbox: account.mailbox,
					userId: row.userId,
					rfcMessageId: incoming.rfcMessageId,
					folder,
					uidValidity,
					uid: message.uid,
					status: "UNRESOLVED",
					reason: "No canonical company or contact match",
					candidateIds:
						kind === "inbox"
							? [incoming.from.email]
							: incoming.recipients.map((recipient) => recipient.email),
				},
				update: {},
				select: { id: true },
			});
			evidence.dispositionId = disposition.id;
		}
		summary.evidence.push(evidence);
	}
}

export function createPurelymailClient(
	mailbox: PurelymailAccount["mailbox"],
	password: string,
): ImapFlow {
	return createReadOnlyImapClient(mailbox, password, PURELYMAIL_IMAP.host);
}

export function createPartwallZohoClient(password: string): ImapFlow {
	return createReadOnlyImapClient(
		PARTWALL_ZOHO_IMAP.mailbox,
		password,
		PARTWALL_ZOHO_IMAP.host,
	);
}

function createReadOnlyImapClient(
	mailbox: string,
	password: string,
	host: string,
): ImapFlow {
	return new ImapFlow({
		host,
		port: PURELYMAIL_IMAP.port,
		secure: PURELYMAIL_IMAP.secure,
		servername: host,
		auth: { user: mailbox, pass: password },
		disableAutoIdle: true,
		logger: false,
		connectionTimeout: PURELYMAIL_IMAP.connectionTimeoutMs,
		greetingTimeout: PURELYMAIL_IMAP.greetingTimeoutMs,
		socketTimeout: PURELYMAIL_IMAP.socketTimeoutMs,
		maxLiteralSize: PURELYMAIL_IMAP.maxMessageBytes + 1,
		maxResponseSize: PURELYMAIL_IMAP.maxMessageBytes + 16_384,
	});
}

export async function discoverSentFolder(client: ImapFlow): Promise<string> {
	const folders = await client.list();
	const special = folders.find(
		(folder) => folder.specialUse?.toLowerCase() === "\\sent",
	);
	if (special) return special.path;
	const fallback = folders.find((folder) =>
		/(^|[./ ])sent($|[./ ])?/i.test(folder.path),
	);
	if (fallback) return fallback.path;
	throw new Error("Purelymail did not advertise a Sent folder.");
}

class MissingPurelymailSender extends Error {}

export async function parseIncomingMessage(
	source: Buffer,
	uid: number,
	uidValidity: string,
	internalDate?: Date | string,
	kind: FolderKind = "sent",
	mailbox: PurelymailAccount["mailbox"] = PURELYMAIL_IMAP.mailbox,
): Promise<IncomingMessage> {
	const parsed = await simpleParser(source, {
		skipHtmlToText: true,
		skipTextToHtml: true,
		skipImageLinks: true,
		maxHtmlLengthToParse: 0,
	});
	const from = participantsOf(parsed.from)[0];
	if (!from) {
		throw new MissingPurelymailSender(
			"Purelymail message has no valid sender.",
		);
	}
	const to = participantsOf(parsed.to).map((participant) => ({
		...participant,
		kind: "to" as const,
	}));
	const cc = participantsOf(parsed.cc).map((participant) => ({
		...participant,
		kind: "cc" as const,
	}));
	const recipients = uniqueRecipients([...to, ...cc]);
	const fallbackPrefix = kind === "inbox" ? "purelymail-inbox" : "purelymail";
	const domain = mailbox.split("@")[1];
	const fallbackId = `${fallbackPrefix}-${uidValidity}-${uid}@${domain}`;
	const rfcMessageId = normaliseMessageId(parsed.messageId ?? fallbackId);
	const references = Array.isArray(parsed.references)
		? parsed.references.join(" ")
		: (parsed.references ?? null);
	const rootId =
		rootMessageIdFrom({
			references,
			inReplyTo: parsed.inReplyTo ?? null,
			messageId: rfcMessageId,
		}) ?? rfcMessageId;
	return {
		rfcMessageId,
		rootId,
		subject: parsed.subject?.trim() || null,
		from,
		recipients,
		body: parsed.text?.trim() ?? "",
		sentAt: parsed.date ?? dateOf(internalDate),
	};
}

function participantsOf(
	value: AddressObject | AddressObject[] | undefined,
): Participant[] {
	const objects = value ? (Array.isArray(value) ? value : [value]) : [];
	return objects.flatMap((object) => object.value.flatMap(participantOf));
}

function participantOf(value: EmailAddress): Participant[] {
	if (value.group) return value.group.flatMap(participantOf);
	if (!value.address) return [];
	const participant = parseAddress(value.address);
	if (!participant) return [];
	return [{ ...participant, name: value.name.trim() || null }];
}

function uniqueRecipients<T extends Participant & { kind: "to" | "cc" }>(
	values: T[],
): T[] {
	const seen = new Set<string>();
	return values.filter((value) => {
		if (seen.has(value.email)) return false;
		seen.add(value.email);
		return true;
	});
}

function dateOf(value?: Date | string): Date {
	if (value instanceof Date) return value;
	if (value) {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) return parsed;
	}
	return new Date();
}

function emptySummary(
	status: PurelymailPollSummary["status"],
	mailbox: PurelymailAccount["mailbox"] = PURELYMAIL_IMAP.mailbox,
): PurelymailPollSummary {
	return {
		status,
		mailbox,
		businessUnit: null,
		folder: null,
		uidValidity: null,
		attempted: 0,
		processed: 0,
		unresolved: 0,
		duplicates: 0,
		failed: 0,
		evidence: [],
	};
}
