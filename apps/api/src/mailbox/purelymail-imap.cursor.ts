import { z } from "zod";
import { PURELYMAIL_IMAP } from "./purelymail-imap.config";

const cursorSchema = z.object({
	folder: z.string().min(1),
	uidValidity: z.string().regex(/^[1-9]\d*$/),
	uid: z.number().int().nonnegative(),
});

const cursorsSchema = z.object({
	sent: cursorSchema.nullable(),
	inbox: cursorSchema.nullable(),
});

export type PurelymailCursor = z.infer<typeof cursorSchema>;

export function readPurelymailCursors(value: string | null) {
	const empty = { sent: null, inbox: null };
	if (!value) return empty;
	try {
		const serialized = JSON.parse(value);
		const current = cursorsSchema.safeParse(serialized);
		if (current.success) return current.data;
		const legacy = cursorSchema.safeParse(serialized);
		return legacy.success ? { ...empty, sent: legacy.data } : empty;
	} catch {
		return empty;
	}
}

export function currentPurelymailUid(
	cursor: PurelymailCursor | null,
	position: Omit<PurelymailCursor, "uid">,
): number {
	return cursor?.folder === position.folder &&
		cursor.uidValidity === position.uidValidity
		? cursor.uid
		: 0;
}

export function selectPurelymailUids(found: number[], lastUid: number): number[] {
	return found
		.filter((uid) => uid > lastUid)
		.sort((left, right) => left - right)
		.slice(0, PURELYMAIL_IMAP.maxMessagesPerTick);
}
