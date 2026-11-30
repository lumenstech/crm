import { describe, expect, it } from "bun:test";
import {
	DANNY_PURELYMAIL_MAILBOX,
	isDannyMcpMailboxIdentity,
} from "../src/mailbox/mcp-mailbox-policy";

import { PURELYMAIL_IMAP } from "../src/mailbox/purelymail-imap.config";

describe("MCP Purelymail mailbox policy", () => {
	it("allows Danny's Lumens mailbox for a verified OAuth subject", () => {
		expect(
			isDannyMcpMailboxIdentity({
				email: "DANNY@LUMENSTECHNOLOGY.COM",
				mailbox: DANNY_PURELYMAIL_MAILBOX,
			}),
		).toBe(true);
	});

	it("allows the same verified owner to read the exact Data-Gear mailbox", () => {
		expect(
			isDannyMcpMailboxIdentity({
				email: DANNY_PURELYMAIL_MAILBOX,
				mailbox: PURELYMAIL_IMAP.mailbox.toUpperCase(),
			}),
		).toBe(true);
	});

	it("denies every other user and mailbox", () => {
		expect(
			isDannyMcpMailboxIdentity({
				email: "other@example.com",
				mailbox: DANNY_PURELYMAIL_MAILBOX,
			}),
		).toBe(false);
		expect(
			isDannyMcpMailboxIdentity({
				email: DANNY_PURELYMAIL_MAILBOX,
				mailbox: "info@partwall.com",
			}),
		).toBe(false);
		expect(
			isDannyMcpMailboxIdentity({
				email: "other@example.com",
				mailbox: PURELYMAIL_IMAP.mailbox,
			}),
		).toBe(false);
		expect(
			isDannyMcpMailboxIdentity({
				email: PURELYMAIL_IMAP.mailbox,
				mailbox: PURELYMAIL_IMAP.mailbox,
			}),
		).toBe(false);
		expect(
			isDannyMcpMailboxIdentity({
				email: DANNY_PURELYMAIL_MAILBOX,
				mailbox: "other@data-gear.com",
			}),
		).toBe(false);
	});
});
