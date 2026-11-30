"use client";

import { Button } from "@crm/ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@crm/ui/components/card";
import { Input } from "@crm/ui/components/input";
import { useState } from "react";
import { z } from "zod";

const message = z.object({
	uid: z.number(),
	subject: z.string(),
	from: z.string(),
	to: z.string(),
	date: z.string().nullable(),
});
const searchResult = z.object({
	uidValidity: z.string(),
	messages: z.array(message),
});
const previewResult = z.object({ body: z.string(), truncated: z.boolean() });
const errorResult = z.object({ message: z.string() });
type Folder = "inbox" | "sent";
const mailboxes = [
	{ address: "danny@lumenstechnology.com", label: "Lumens Technology" },
	{ address: "info@partwall.com", label: "PartWall" },
] as const;
type Mailbox = (typeof mailboxes)[number]["address"];
type MailboxRequest =
	| { action: "search"; mailbox: Mailbox; folder: Folder; query: string }
	| {
			action: "read";
			mailbox: Mailbox;
			folder: Folder;
			uid: number;
			uidValidity: string;
	  };

async function mailboxRequest<T>(
	body: MailboxRequest,
	schema: z.ZodType<T>,
): Promise<T> {
	const response = await fetch("/api/mobile-crm/mailbox", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const data = await response.json();
	if (!response.ok) {
		const failure = errorResult.safeParse(data);
		throw new Error(
			failure.success ? failure.data.message : "Mailbox unavailable.",
		);
	}
	return schema.parse(data);
}

export function MobileMailbox() {
	const [folder, setFolder] = useState<Folder>("inbox");
	const [mailbox, setMailbox] = useState<Mailbox>(mailboxes[0].address);
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<z.infer<typeof searchResult> | null>(
		null,
	);
	const [preview, setPreview] = useState<{
		message: z.infer<typeof message>;
		content: z.infer<typeof previewResult>;
	} | null>(null);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	async function search() {
		setPending(true);
		setError("");
		setPreview(null);
		setResults(null);
		try {
			setResults(
				await mailboxRequest(
					{ action: "search", mailbox, folder, query },
					searchResult,
				),
			);
		} catch (failure) {
			setError(
				failure instanceof Error ? failure.message : "Mailbox search failed.",
			);
		} finally {
			setPending(false);
		}
	}

	async function open(item: z.infer<typeof message>) {
		if (!results) return;
		setPending(true);
		setError("");
		try {
			const content = await mailboxRequest(
				{
					action: "read",
					mailbox,
					folder,
					uid: item.uid,
					uidValidity: results.uidValidity,
				},
				previewResult,
			);
			setPreview({ message: item, content });
		} catch (failure) {
			setError(
				failure instanceof Error
					? failure.message
					: "Message could not be opened.",
			);
		} finally {
			setPending(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>Business email</CardTitle>
				<CardDescription>{mailbox}</CardDescription>
			</CardHeader>
			<CardContent className="grid min-w-0 gap-4">
				<form
					className="grid gap-3"
					onSubmit={(event) => {
						event.preventDefault();
						if (!pending) void search();
					}}
				>
					<div className="flex flex-wrap gap-2">
						{mailboxes.map(({ address, label }) => (
							<Button
								key={address}
								type="button"
								variant={mailbox === address ? "secondary" : "outline"}
								aria-pressed={mailbox === address}
								disabled={pending}
								onClick={() => {
									setMailbox(address);
									setResults(null);
									setPreview(null);
									setError("");
								}}
							>
								{label}
							</Button>
						))}
					</div>
					<div className="flex flex-wrap gap-2">
						{(["inbox", "sent"] as const).map((option) => (
							<Button
								key={option}
								type="button"
								variant={folder === option ? "secondary" : "outline"}
								aria-pressed={folder === option}
								disabled={pending}
								onClick={() => {
									setFolder(option);
									setResults(null);
									setPreview(null);
									setError("");
								}}
							>
								{option === "inbox" ? "Inbox" : "Sent"}
							</Button>
						))}
					</div>
					<Input
						type="search"
						aria-label="Search email"
						placeholder="Search sender, subject, or message"
						maxLength={160}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<Button type="submit" disabled={pending}>
						Search last 90 days
					</Button>
				</form>
				{pending ? <p role="status">Reading mailbox…</p> : null}
				{error ? <p role="alert">{error}</p> : null}
				{preview ? (
					<article className="grid min-w-0 gap-2">
						<div>
							<Button
								type="button"
								variant="outline"
								onClick={() => setPreview(null)}
							>
								Back to results
							</Button>
						</div>
						<h3 className="break-words font-medium">
							{preview.message.subject}
						</h3>
						<p className="break-words text-sm text-muted-foreground">
							{preview.message.from}
						</p>
						<p className="whitespace-pre-wrap break-words text-sm">
							{preview.content.body || "This message has no text preview."}
						</p>
						{preview.content.truncated ? <p>Preview shortened.</p> : null}
					</article>
				) : (
					results &&
					(results.messages.length ? (
						<ul className="grid gap-2">
							{results.messages.map((item) => (
								<li key={item.uid} className="min-w-0">
									<Button
										type="button"
										variant="outline"
										disabled={pending}
										onClick={() => void open(item)}
									>
										<span className="truncate">{item.subject}</span>
									</Button>
									<p className="truncate text-sm text-muted-foreground">
										{folder === "inbox" ? item.from : item.to}
										{item.date
											? ` · ${new Date(item.date).toLocaleDateString()}`
											: ""}
									</p>
								</li>
							))}
						</ul>
					) : (
						<p>No matching messages.</p>
					))
				)}
			</CardContent>
		</Card>
	);
}
