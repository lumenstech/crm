import { apiUrl } from "@crm/auth";
import type { Db } from "@crm/db";
import {
	ForbiddenException,
	Injectable,
	UnauthorizedException,
} from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { InjectDatabase } from "../database/database.constants";
import {
	DANNY_PURELYMAIL_MAILBOX,
	isDannyMcpMailboxIdentity,
} from "./mcp-mailbox-policy";

const MCP_RESOURCE_URL =
	process.env.MCP_PUBLIC_URL?.trim() || "https://comp-crm-mcp.516labs.com/mcp";

const jwks = createRemoteJWKSet(new URL("/api/auth/jwks", apiUrl));
const oauthClaims = z.object({
	sub: z.string().min(1),
	scope: z.string().min(1),
});

export type McpMailboxIdentity = {
	userId: string;
	email: string;
};

@Injectable()
export class McpMailboxAuthService {
	constructor(@InjectDatabase() private readonly db: Db) {}

	async requireDanny(request: {
		headers: { authorization?: string | string[] | undefined };
	}): Promise<McpMailboxIdentity> {
		const authorization = Array.isArray(request.headers.authorization)
			? request.headers.authorization[0]
			: request.headers.authorization;
		const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
		if (!token) throw new UnauthorizedException();

		let userId: string | undefined;
		try {
			const verified = await jwtVerify(token, jwks, {
				issuer: apiUrl,
				audience: MCP_RESOURCE_URL,
			});
			const claims = oauthClaims.safeParse(verified.payload);
			if (!claims.success) {
				throw new Error("OAuth mailbox scope or subject is missing.");
			}
			const scopes = new Set(claims.data.scope.split(/\s+/).filter(Boolean));
			if (!scopes.has("crm:read")) {
				throw new Error("OAuth mailbox scope is missing.");
			}
			userId = claims.data.sub;
		} catch {
			throw new UnauthorizedException();
		}

		const user = await this.db.user.findUnique({
			where: { id: userId },
			select: { id: true, email: true, emailVerified: true },
		});
		if (
			!user ||
			!isDannyMcpMailboxIdentity({
				email: user.email,
				emailVerified: user.emailVerified,
				mailbox: DANNY_PURELYMAIL_MAILBOX,
			})
		) {
			throw new ForbiddenException();
		}

		return { userId: user.id, email: user.email };
	}
}
