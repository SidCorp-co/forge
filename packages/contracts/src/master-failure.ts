import { z } from "zod";
import type { MasterPassTokens } from "./master-standing.js";
import { REASON_NOTE_MAX } from "./reason-text.js";

export const MASTER_FAILURE_KINDS = [
	"pane_dead",
	"mcp_disconnected",
	"login_expired",
	"placement_stopped",
	"placement_failing",
] as const;
export type MasterFailureKind = (typeof MASTER_FAILURE_KINDS)[number];

export const MASTER_PANE_DEAD_AFTER_SECONDS = 3 * 60;

export function weighTokens(t: MasterPassTokens): number {
	return t.input + t.output + t.cacheCreation + Math.round(t.cacheRead / 10);
}

export const MASTER_FIXED_LOAD_TOKENS = 40_000;

export const MASTER_COSTLY_PASS_TOKENS = 400_000;

export const masterStandingRequestSchema = z.discriminatedUnion("op", [
	z.strictObject({
		op: z.literal("down"),
		projectId: z.uuid(),
		by: z.string().trim().min(1).max(200),
		why: z.string().trim().min(1).max(REASON_NOTE_MAX),
	}),
	z.strictObject({ op: z.literal("up"), projectId: z.uuid() }),
]);
export const MASTER_STANDING_SHAPE =
	'{ op: "down", projectId: uuid, by: string (1-200), why: string (1-1000) } or { op: "up", projectId: uuid }';
