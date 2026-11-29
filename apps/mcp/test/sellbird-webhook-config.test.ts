import { describe, expect, it } from "bun:test";
import { parseSellbirdWebhookSecrets } from "../src/sellbird-webhook-config";

describe("Sellbird webhook routes", () => {
	it("leaves legacy-only installations without scoped routes", () => {
		expect(parseSellbirdWebhookSecrets(undefined, "legacy").size).toBe(0);
	});

	it("resolves only explicitly configured units", () => {
		const secrets = parseSellbirdWebhookSecrets(
			'{"partwall":"partwall-secret","energybms":"energybms-secret"}',
			"legacy",
		);
		expect(secrets.get("partwall")).toBe("partwall-secret");
		expect(secrets.get("energybms")).toBe("energybms-secret");
		expect(secrets.get("data-gear")).toBeUndefined();
	});

	it.each([
		'{"partwall":"shared","energybms":"shared"}',
		'{"partwall":"legacy"}',
		'{"PartWall":"valid"}',
		'{"partwall":" "}',
		'["secret"]',
		'{"partwall":',
	])("rejects unsafe or malformed config", (raw) => {
		expect(() => parseSellbirdWebhookSecrets(raw, "legacy")).toThrow(
			/SELLBIRD_WEBHOOK_SECRETS_JSON/,
		);
	});
});
