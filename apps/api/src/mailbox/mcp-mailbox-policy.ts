export const DANNY_PURELYMAIL_MAILBOX = "danny@lumenstechnology.com";

export function isDannyMcpMailboxIdentity(input: {
	email: string;
	emailVerified: boolean;
	mailbox: string;
}): boolean {
	return (
		input.email.trim().toLowerCase() === DANNY_PURELYMAIL_MAILBOX &&
		input.emailVerified &&
		input.mailbox.trim().toLowerCase() === DANNY_PURELYMAIL_MAILBOX
	);
}
