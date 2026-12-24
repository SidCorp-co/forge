// What goes wrong with a project's master that nothing said aloud (ISS-1639, REQ-122 criteria 1-7):
// its pane is gone while core holds it live, its `forge` server dropped, its login ran out. Each is
// a failure core records once, tells the owner once, and clears when the master serves again; the
// token meter beside it records what each pass cost and flags the costly ones that did nothing.

import { z } from "zod";
import type { MasterPassTokens } from "./master-standing.js";
import { REASON_NOTE_MAX } from "./reason-text.js";

export const MASTER_FAILURE_KINDS = [
	"pane_dead",
	"mcp_disconnected",
	"login_expired",
	// the box tried to place the master `claude --bg` and stopped at its bound (ISS-2234 criterion 5)
	"placement_stopped",
] as const;
export type MasterFailureKind = (typeof MASTER_FAILURE_KINDS)[number];

/**
 * How long a master's pane must read absent, on verdicts that span it, before it is a failure: a pane
 * is absent for the minutes a placement takes, and an owner restarting the box ends it for a moment.
 */
export const MASTER_PANE_DEAD_AFTER_SECONDS = 3 * 60;

/**
 * What a pass's tokens weigh against the quota: a cache read is a tenth of a fresh token, and a
 * master reads its whole conversation from cache on every call, so counting each one whole would
 * flag every pass.
 */
export function weighTokens(t: MasterPassTokens): number {
	return t.input + t.output + t.cacheCreation + Math.round(t.cacheRead / 10);
}

/**
 * A master's fixed load, with its brief, is at most this many tokens at the first call of a pass
 * (REQ-122 criterion 4: 30-40k or less); a pass that opens heavier is counted in the owner's day.
 */
export const MASTER_FIXED_LOAD_TOKENS = 40_000;

/** A pass weighing at least this much (`weighTokens`) and doing nothing is flagged to the owner. */
export const MASTER_COSTLY_PASS_TOKENS = 400_000;

/**
 * What the runner tells core the moment an owner stands a project's master down or lifts it
 * (ISS-1639 criterion 8): core learns the stand-down from the act, not only from the next sweep.
 */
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
