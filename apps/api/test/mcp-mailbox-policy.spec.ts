import { describe, expect, it } from "bun:test";
import {
	DANNY_PURELYMAIL_MAILBOX,
	isDannyMcpMailboxIdentity,
} from "../src/mailbox/mcp-mailbox-policy";

describe("MCP Purelymail mailbox policy", () => {
	it("allows only Danny's exact mailbox for a verified OAuth subject", () => {
		expect(
			isDannyMcpMailboxIdentity({
				email: "DANNY@LUMENSTECHNOLOGY.COM",
				mailbox: DANNY_PURELYMAIL_MAILBOX,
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
	});
});
