import { describe, expect, it } from "bun:test";
import { PURELYMAIL_ACCOUNTS } from "../src/mailbox/purelymail-imap.config";
import {
	currentPurelymailUid,
	readPurelymailCursors,
	readPurelymailMailboxCursors,
	selectPurelymailUids,
} from "../src/mailbox/purelymail-imap.cursor";
import { parseIncomingMessage } from "../src/mailbox/purelymail-imap.service";

const sent = { folder: "Sent", uidValidity: "123", uid: 42 };
const inbox = { folder: "INBOX", uidValidity: "321", uid: 74 };

describe("Purelymail folder synchronization", () => {
	it("uses the dedicated Gmail login and credential for PartWall", () => {
		expect(PURELYMAIL_ACCOUNTS).toContainEqual({
			mailbox: "info@partwall.com",
			login: "partwall0@gmail.com",
			host: "imap.gmail.com",
			businessUnit: "partwall",
			passwordKey: "GMAIL_PARTWALL_IMAP_APP_PASSWORD",
		});
		expect(PURELYMAIL_ACCOUNTS).toContainEqual({
			mailbox: "danny@lumenstechnology.com",
			login: "danny@lumenstechnology.com",
			host: "imap.purelymail.com",
			businessUnit: "lumens-technology",
			passwordKey: "PURELYMAIL_LUMENS_IMAP_PASSWORD",
		});
		expect(PURELYMAIL_ACCOUNTS).toContainEqual({
			mailbox: "sales@data-gear.com",
			login: "sales@data-gear.com",
			host: "imap.purelymail.com",
			businessUnit: "data-gear",
			passwordKey: "PURELYMAIL_IMAP_PASSWORD",
		});
	});

	it("preserves all three independent mailbox checkpoints", () => {
		const all = {
			"sales@data-gear.com": { sent, inbox },
			"danny@lumenstechnology.com": { sent: null, inbox },
			"info@partwall.com": { sent, inbox: { ...inbox, uid: 97 } },
		};
		expect(readPurelymailMailboxCursors(JSON.stringify(all))).toEqual(all);
	});

	it("preserves the legacy Sent checkpoint when adding Inbox", () => {
		expect(readPurelymailCursors(JSON.stringify(sent))).toEqual({
			sent,
			inbox: null,
		});
		expect(readPurelymailCursors(JSON.stringify({ sent, inbox }))).toEqual({
			sent,
			inbox,
		});
	});

	it("resumes by folder and UIDVALIDITY and bounds the batch in UID order", () => {
		expect(currentPurelymailUid(inbox, inbox)).toBe(74);
		expect(currentPurelymailUid(inbox, sent)).toBe(0);
		expect(currentPurelymailUid(inbox, { ...inbox, uidValidity: "322" })).toBe(
			0,
		);
		const found = Array.from({ length: 80 }, (_, i) => 150 - i);
		expect(selectPurelymailUids(found, 74)).toEqual(
			Array.from({ length: 50 }, (_, i) => 75 + i),
		);
	});

	it("migrates existing checkpoints to Data-Gear and preserves both mailboxes", () => {
		const dataGear = { sent, inbox };
		const lumens = { sent: null, inbox: { ...inbox, uid: 103 } };
		expect(readPurelymailMailboxCursors(JSON.stringify(sent))).toEqual({
			"sales@data-gear.com": { sent, inbox: null },
		});
		expect(readPurelymailMailboxCursors(JSON.stringify(dataGear))).toEqual({
			"sales@data-gear.com": dataGear,
		});
		const both = {
			"sales@data-gear.com": dataGear,
			"danny@lumenstechnology.com": lumens,
		};
		expect(readPurelymailMailboxCursors(JSON.stringify(both))).toEqual(both);
	});

	it("keeps Inbox and legacy Sent identities distinct without a Message-ID", async () => {
		const source = Buffer.from(
			"From: buyer@example.test\r\nTo: sales@data-gear.com\r\n\r\nPlease quote.\r\n",
		);
		const sentMessage = await parseIncomingMessage(source, 42, "123");
		const inboxMessage = await parseIncomingMessage(
			source,
			42,
			"123",
			undefined,
			"inbox",
		);
		expect(sentMessage.rfcMessageId).toContain("purelymail-123-42@");
		expect(inboxMessage.rfcMessageId).toContain("purelymail-inbox-123-42@");
		expect(inboxMessage.from.email).toBe("buyer@example.test");
		expect(inboxMessage.body).toBe("Please quote.");
		const lumensMessage = await parseIncomingMessage(
			source,
			42,
			"123",
			undefined,
			"inbox",
			"danny@lumenstechnology.com",
		);
		expect(lumensMessage.rfcMessageId).toContain(
			"purelymail-inbox-123-42@lumenstechnology.com",
		);
	});
});
