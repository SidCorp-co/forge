// What has a Claude Code session stopped where nobody answers it (ISS-2408): read by the box off the
// screen, recorded and alerted on by core.

import { z } from "zod";

export const SESSION_STOP_KINDS = [
	"dialog",
	"permission",
	"development_channels",
	"account_switch",
	"login_required",
	"auto_continue_stopped",
	"usage_limit",
] as const;
export type SessionStopKind = (typeof SESSION_STOP_KINDS)[number];

export const sessionStopSchema = z.strictObject({
	kind: z.enum(SESSION_STOP_KINDS),
	text: z.string().trim().min(1).max(400),
	options: z.array(z.string().trim().min(1).max(200)).max(8),
});
export type SessionStop = z.infer<typeof sessionStopSchema>;

/** How long a stop stands before its holder is told, where the session names no other. */
export const SESSION_STOP_ALERT_AFTER_MS = 10 * 60_000;
