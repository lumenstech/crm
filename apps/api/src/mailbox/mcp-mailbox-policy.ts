export const DANNY_PURELYMAIL_MAILBOX = "danny@lumenstechnology.com";

export function isDannyMcpMailboxIdentity(input: {
	email: string;
	mailbox: string;
}): boolean {
	return (
		input.email.trim().toLowerCase() === DANNY_PURELYMAIL_MAILBOX &&
		input.mailbox.trim().toLowerCase() === DANNY_PURELYMAIL_MAILBOX
	);
}
