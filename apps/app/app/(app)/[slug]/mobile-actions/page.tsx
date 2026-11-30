import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import {
	PageShell,
	PageShellContent,
	PageShellDescription,
	PageShellHeader,
	PageShellHeading,
	PageShellTitle,
} from "@/components/page-shell";
import { requireSession } from "@/lib/session";
import { MobileCrmActions } from "./mobile-crm-actions";
import { MobileMailbox } from "./mobile-mailbox";

export const instant = false;

export const metadata: Metadata = {
	title: "Mobile CRM Actions",
};

export default async function MobileActionsPage() {
	await connection();
	const session = await requireSession();

	return (
		<PageShell>
			<PageShellHeader>
				<PageShellHeading>
					<PageShellTitle>Mobile CRM Actions</PageShellTitle>
					<PageShellDescription>
						Search accounts, review leads, and open business email from your
						phone.
					</PageShellDescription>
				</PageShellHeading>
			</PageShellHeader>
			<PageShellContent>
				{session.user.email.toLowerCase() === "danny@lumenstechnology.com" ? (
					<MobileMailbox />
				) : null}
				<Suspense
					fallback={<div className="text-sm text-muted-foreground">Loading…</div>}
				>
					<MobileCrmActions />
				</Suspense>
			</PageShellContent>
		</PageShell>
	);
}
