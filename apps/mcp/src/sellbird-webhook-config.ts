import { z } from "zod";

const webhookSecrets = z.record(
	z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
	z.string().trim().min(1),
);

export function parseSellbirdWebhookSecrets(
	raw: string | undefined,
	legacySecret: string | undefined,
): ReadonlyMap<string, string> {
	if (!raw?.trim()) return new Map();

	try {
		const configured = webhookSecrets.parse(JSON.parse(raw));
		const routes = new Map(Object.entries(configured));
		const usedSecrets = new Set(legacySecret ? [legacySecret] : []);
		for (const secret of routes.values()) {
			if (usedSecrets.has(secret)) throw new Error("Duplicate signing secret.");
			usedSecrets.add(secret);
		}
		return routes;
	} catch {
		throw new Error(
			"SELLBIRD_WEBHOOK_SECRETS_JSON must map business-unit slugs to distinct nonempty secrets.",
		);
	}
}
