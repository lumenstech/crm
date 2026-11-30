import { PURELYMAIL_IMAP } from "./purelymail-imap.config";

export const DANNY_PURELYMAIL_MAILBOX = PURELYMAIL_IMAP.lumensMailbox;

export function isDannyMcpMailboxIdentity(input: {
	email: string;
	mailbox: string;
}): boolean {
	return (
		input.email.trim().toLowerCase() === DANNY_PURELYMAIL_MAILBOX &&
		(input.mailbox.trim().toLowerCase() === DANNY_PURELYMAIL_MAILBOX ||
			input.mailbox.trim().toLowerCase() === PURELYMAIL_IMAP.mailbox)
	);
}
