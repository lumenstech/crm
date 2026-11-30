export const PURELYMAIL_IMAP = {
	host: "imap.purelymail.com",
	gmailHost: "imap.gmail.com",
	port: 993,
	secure: true,
	mailbox: "sales@data-gear.com",
	lumensMailbox: "danny@lumenstechnology.com",
	partwallMailbox: "info@partwall.com",
	inbox: "INBOX",
	source: "purelymail" as const,
	maxMessagesPerTick: 50,
	maxMessageBytes: 512_000,
	pollIntervalMs: 60_000,
	connectionTimeoutMs: 10_000,
	greetingTimeoutMs: 10_000,
	socketTimeoutMs: 30_000,
	searchResultLimit: 20,
	searchDays: 90,
	bodyPreviewChars: 24_000,
} as const;

export const PURELYMAIL_ACCOUNTS = [
	{
		mailbox: PURELYMAIL_IMAP.mailbox,
		login: PURELYMAIL_IMAP.mailbox,
		host: PURELYMAIL_IMAP.host,
		businessUnit: "data-gear",
		passwordKey: "PURELYMAIL_IMAP_PASSWORD",
	},
	{
		mailbox: PURELYMAIL_IMAP.lumensMailbox,
		login: PURELYMAIL_IMAP.lumensMailbox,
		host: PURELYMAIL_IMAP.host,
		businessUnit: "lumens-technology",
		passwordKey: "PURELYMAIL_LUMENS_IMAP_PASSWORD",
	},
	{
		mailbox: PURELYMAIL_IMAP.partwallMailbox,
		login: "partwall0@gmail.com",
		host: PURELYMAIL_IMAP.gmailHost,
		businessUnit: "partwall",
		passwordKey: "GMAIL_PARTWALL_IMAP_APP_PASSWORD",
	},
] as const;

export type PurelymailAccount = (typeof PURELYMAIL_ACCOUNTS)[number];
