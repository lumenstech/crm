import { describe, expect, it } from "bun:test";
import { mailboxReadInput, mailboxSearchInput } from "../src/schemas";

const mailbox = "danny@lumenstechnology.com";

describe("MCP mailbox tools", () => {
	it("defaults search to a paginated read-only query", () => {
		const parsed = mailboxSearchInput.parse({
			mailbox,
			folder: "inbox",
		});
		expect(parsed.query).toBe("");
		expect(parsed.limit).toBe(20);
		expect(parsed.cursor).toBeUndefined();
	});

	it("accepts date bounds and cursors for both folders", () => {
		const parsed = mailboxSearchInput.parse({
			mailbox,
			folder: "sent",
			from: "2026-09-01T00:00:00Z",
			to: "2026-11-29T23:59:59Z",
			cursor: "42",
			limit: 50,
		});
		expect(parsed.folder).toBe("sent");
		expect(parsed.cursor).toBe("42");
		expect(
			mailboxReadInput.parse({
				mailbox,
				folder: "sent",
				uid: 42,
				uidValidity: "123",
			}).uidValidity,
		).toBe("123");
	});

	it("leaves mailbox identity enforcement to the authenticated API", () => {
		expect(
			mailboxSearchInput.safeParse({
				mailbox: "info@partwall.com",
				folder: "inbox",
			}).success,
		).toBe(true);
	});
});
