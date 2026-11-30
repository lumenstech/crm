import { describe, expect, it } from "bun:test";
import {
	DANNY_PURELYMAIL_MAILBOX,
	isDannyMcpMailboxIdentity,
} from "../src/mailbox/mcp-mailbox-policy";

describe("MCP Purelymail mailbox policy", () => {
	it("allows only Danny's verified exact mailbox", () => {
		expect(
			isDannyMcpMailboxIdentity({
				email: "DANNY@LUMENSTECHNOLOGY.COM",
				emailVerified: true,
				mailbox: DANNY_PURELYMAIL_MAILBOX,
			}),
		).toBe(true);
	});

	it("denies unverified users and every other mailbox", () => {
		expect(
			isDannyMcpMailboxIdentity({
				email: DANNY_PURELYMAIL_MAILBOX,
				emailVerified: false,
				mailbox: DANNY_PURELYMAIL_MAILBOX,
			}),
		).toBe(false);
		expect(
			isDannyMcpMailboxIdentity({
				email: "other@example.com",
				emailVerified: true,
				mailbox: DANNY_PURELYMAIL_MAILBOX,
			}),
		).toBe(false);
		expect(
			isDannyMcpMailboxIdentity({
				email: DANNY_PURELYMAIL_MAILBOX,
				emailVerified: true,
				mailbox: "info@partwall.com",
			}),
		).toBe(false);
	});
});
