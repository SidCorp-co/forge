import { z } from "zod";

// one declaration of the schedule fire vocabulary (design automation rev 1, steps tick, route,
// skipped and streak; ISS-112): core's schedule_runs CHECKs, the one fire writer, alert A5 and the web
// read the values from here.

export const SCHEDULE_KINDS = [
	"prompt",
	"script",
	"release_batch",
	"sentry_pull",
	"status_report",
	/** A cleanup window (REQ-79 BC-7): starts the project's cleanup run on its own slot. */
	"cleanup",
	/** A daily review (ISS-862): hands the project's master its review brief, a nudge in its pane. */
	"daily_review",
	/** A beta port (ISS-923, ISS-982): core files forge-beta's issues as Feedback in their same-slug project here and mirrors the work back. */
	"beta_port",
] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

/** Why a daily review fire reached no master, recorded as its refusal (`schedule_runs.refusal`): missed by name. */
export const DAILY_REVIEW_FIRE_REFUSALS = [
	"DAILY_REVIEW_NO_MASTER",
	"DAILY_REVIEW_MASTER_SILENT",
	"DAILY_REVIEW_ALREADY_TODAY",
] as const;
export type DailyReviewFireRefusal =
	(typeof DAILY_REVIEW_FIRE_REFUSALS)[number];

/**
 * Where a `beta_port` fire reads forge-beta's address and token: two secrets of the schedule's own
 * project, written with `PUT /api/projects/:id/secrets/integration/forge-beta-url` and
 * `.../integration/forge-beta-token`. Nothing else is read: no env var, no file.
 */
export const BETA_PORT_SECRET_SCOPE = "integration";
export const BETA_PORT_SECRET_NAMES = {
	url: "forge-beta-url",
	token: "forge-beta-token",
	/** Where a person opens beta's pages: its web origin, which is not its API host. Optional: without it a ported item carries no link. */
	webUrl: "forge-beta-web-url",
} as const;

/** Why a `beta_port` fire did nothing, recorded as its refusal (`schedule_runs.refusal`). */
export const BETA_PORT_FIRE_REFUSALS = [
	"BETA_PORT_SECRET_MISSING",
	"BETA_PORT_BETA_UNREADABLE",
	/** The owner's ruling, whose time is the cutoff, is not in the org's knowledge. */
	"BETA_PORT_CUTOFF_MISSING",
	/** Another fire of a beta port in this project is still running. */
	"BETA_PORT_FIRE_LIVE",
] as const;
export type BetaPortFireRefusal = (typeof BETA_PORT_FIRE_REFUSALS)[number];

export const SCHEDULE_RUN_TRIGGERS = ["manual", "scheduled"] as const;
export type ScheduleRunTrigger = (typeof SCHEDULE_RUN_TRIGGERS)[number];

export const SCHEDULE_RUN_STATUSES = [
	"success",
	"failed",
	"running",
	"skipped",
] as const;
export type ScheduleRunStatus = (typeof SCHEDULE_RUN_STATUSES)[number];

export const SCHEDULE_RUN_SKIP_REASONS = [
	"no-device",
	"project-not-found",
	"nothing-to-do",
	"gate-refused",
	/** A schedule's own read (its script) found no change and no crossed threshold, so no session was started (ISS-2047, REQ-139). */
	"no-change",
] as const;
export type ScheduleRunSkipReason = (typeof SCHEDULE_RUN_SKIP_REASONS)[number];

export const SCHEDULE_RUN_STREAK_SKIP_REASONS = [
	"no-device",
	"project-not-found",
] as const satisfies readonly ScheduleRunSkipReason[];

/**
 * ISS-2047 (REQ-139): a schedule that wakes an agent reads first. A `prompt` schedule that carries a
 * `script` runs it before anything else and starts its session only when the script returns
 * `{ wake: true, why? }`; `{ wake: false }` ends the fire `skipped` for `no-change`. A script that
 * returns anything else fails the fire `SCHEDULE_GATE_NO_VERDICT`, never a silent wake or a silent sleep.
 */
export const SCHEDULE_GATE_REFUSALS = ["SCHEDULE_GATE_NO_VERDICT"] as const;

/** Consecutive agent runs that took no action before core stretches the schedule's interval or ends it. */
export const SCHEDULE_NO_ACTION_LIMIT = 3;

/** Each stretch doubles the interval; a schedule already at this multiple is ended instead of stretched. */
export const SCHEDULE_MAX_INTERVAL_FACTOR = 8;

/** A run record's text fields stay one short line of prose each. */
const RECORD_TEXT_MAX = 600;

/**
 * The four-line record every scheduled agent run ends in (ISS-2047, REQ-139): what changed since the
 * last run, what it concluded, the action taken with its evidence (or why none and what would make
 * one due), and what comes next, by whom and when. The run posts it with
 * `POST /api/schedules/runs/:fire/record` before its turn ends.
 */
export const scheduleRunRecordSchema = z.strictObject({
	delta: z.string().trim().min(1).max(RECORD_TEXT_MAX),
	conclusion: z.string().trim().min(1).max(RECORD_TEXT_MAX),
	action: z.strictObject({
		taken: z.boolean(),
		/** What was done; or, where nothing was, why not and what would make action due. */
		said: z.string().trim().min(1).max(RECORD_TEXT_MAX),
		/** An id, a sha or a message that shows it. Required where `taken` is true. */
		evidence: z.string().trim().min(1).max(RECORD_TEXT_MAX).optional(),
	}),
	next: z.strictObject({
		what: z.string().trim().min(1).max(RECORD_TEXT_MAX),
		who: z.string().trim().min(1).max(200),
		when: z.string().trim().min(1).max(200),
	}),
});
export type ScheduleRunRecord = z.infer<typeof scheduleRunRecordSchema>;

/**
 * SCHEDULE_DISPATCH_FAILED: nothing was started (no session, no box). SCHEDULE_RUN_FAILED: a fire
 * that runs in core (a script, a release cut, a Sentry pull) ran and failed; its detail is that
 * run's own error, as the fire records it.
 */
export const SCHEDULE_REFUSAL_CODES = [
	"SCHEDULE_REFUSED",
	"SCHEDULE_DISPATCH_FAILED",
	"SCHEDULE_RUN_FAILED",
	/** A run record claims an action and names no evidence of it (ISS-2047). */
	"SCHEDULE_RECORD_NO_EVIDENCE",
	/** A run record posted against a fire that started no agent session (ISS-2047). */
	"SCHEDULE_RECORD_NOT_AN_AGENT_RUN",
	/** A run record posted after its fire ended, which no longer takes one (ISS-2047). */
	"SCHEDULE_RECORD_RUN_ENDED",
] as const;
export type ScheduleRefusalCode = (typeof SCHEDULE_REFUSAL_CODES)[number];

/** Who may change a schedule: its owner with write access; anyone else needs admin, and the save takes it over. */
export function scheduleWritePermission(
	ownerId: string | null,
	actorUserId: string,
): "project.write" | "project.admin" {
	return ownerId !== null && ownerId === actorUserId
		? "project.write"
		: "project.admin";
}
