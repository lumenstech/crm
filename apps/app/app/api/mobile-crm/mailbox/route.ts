import { API_URL } from "@/lib/env";
import { getSession } from "@/lib/session";

const responseHeaders = {
	"cache-control": "private, no-store",
	"content-type": "application/json",
};

export async function POST(request: Request): Promise<Response> {
	if (
		request.headers.get("content-type") !== "application/json" ||
		request.headers.get("sec-fetch-site") === "cross-site"
	) {
		return Response.json({ error: "invalid_request" }, { status: 400 });
	}
	const session = await getSession();
	if (session?.user.email.toLowerCase() !== "danny@lumenstechnology.com") {
		return Response.json({ error: "unauthorized" }, { status: 403 });
	}
	try {
		const response = await fetch(`${API_URL}/mailbox/purelymail`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: request.headers.get("cookie") ?? "",
			},
			body: await request.text(),
			cache: "no-store",
			redirect: "manual",
			signal: AbortSignal.timeout(35_000),
		});
		return new Response(await response.text(), {
			status: response.status,
			headers: responseHeaders,
		});
	} catch {
		return Response.json(
			{ error: "mailbox_unavailable" },
			{ status: 502, headers: responseHeaders },
		);
	}
}
