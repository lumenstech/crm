export function parseSellbirdWebhookSecrets(
	raw: string | undefined,
	legacySecret: string | undefined,
): ReadonlyMap<string, string> {
	if (!raw?.trim()) return new Map();

	try {
		const entries: unknown = JSON.parse(raw);
		if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
			throw new Error();
		}

		const routes = new Map<string, string>();
		const usedSecrets = new Set(legacySecret ? [legacySecret] : []);
		for (const [unit, value] of Object.entries(entries)) {
			const secret = typeof value === "string" ? value.trim() : "";
			if (
				!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(unit) ||
				!secret ||
				usedSecrets.has(secret)
			) {
				throw new Error();
			}
			routes.set(unit, secret);
			usedSecrets.add(secret);
		}
		return routes;
	} catch {
		throw new Error(
			"SELLBIRD_WEBHOOK_SECRETS_JSON must map business-unit slugs to distinct nonempty secrets.",
		);
	}
}
