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
	/** Nothing changed on the project since the last review: no brief is typed into the master's pane (ISS-2139). */
	"DAILY_REVIEW_NO_DELTA",
] as const;
export type DailyReviewFireRefusal =
	(typeof DAILY_REVIEW_FIRE_REFUSALS)[number];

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
	"no-change",
] as const;
export type ScheduleRunSkipReason = (typeof SCHEDULE_RUN_SKIP_REASONS)[number];

export const SCHEDULE_RUN_STREAK_SKIP_REASONS = [
	"no-device",
	"project-not-found",
] as const satisfies readonly ScheduleRunSkipReason[];

/** A skip whose fire ran its work to the end and found nothing: it clears a failing streak like a success. */
export const SCHEDULE_RUN_STREAK_CLEARING_SKIP_REASONS = [
	"nothing-to-do",
] as const satisfies readonly ScheduleRunSkipReason[];

export const SCHEDULE_GATE_REFUSALS = ["SCHEDULE_GATE_NO_VERDICT"] as const;

export const SCHEDULE_NO_ACTION_LIMIT = 3;

export const SCHEDULE_MAX_INTERVAL_FACTOR = 8;

const RECORD_TEXT_MAX = 600;
const RECORD_LIST_MAX = 20;
export const RUN_FAILURE_KINDS = ["deploy", "repository_read"] as const;

export const scheduleRunRecordSchema = z.strictObject({
	couldNotAct: z.boolean().optional(),
	delta: z.string().trim().min(1).max(RECORD_TEXT_MAX),
	conclusion: z.string().trim().min(1).max(RECORD_TEXT_MAX),
	action: z.strictObject({
		taken: z.boolean(),
		said: z.string().trim().min(1).max(RECORD_TEXT_MAX),
		evidence: z.string().trim().min(1).max(RECORD_TEXT_MAX).optional(),
	}),
	next: z.strictObject({
		what: z.string().trim().min(1).max(RECORD_TEXT_MAX),
		who: z.string().trim().min(1).max(200),
		when: z.string().trim().min(1).max(200),
	}),
	/** What a run that weighed proposing an issue read first: earlier fires and closed or shipped issues (ISS-2284 c6). */
	readFirst: z
		.strictObject({
			fires: z.array(z.uuid()).max(RECORD_LIST_MAX).optional(),
			issues: z
				.array(z.string().trim().min(1).max(64))
				.max(RECORD_LIST_MAX)
				.optional(),
		})
		.optional(),
	/** A deploy or repository read that was refused, with what placed it: an integration verification, a case to the access holder (ISS-2284 c7). */
	failure: z
		.strictObject({
			kind: z.enum(RUN_FAILURE_KINDS),
			verification: z.string().trim().min(1).max(RECORD_TEXT_MAX).optional(),
			case: z.string().trim().min(1).max(200).optional(),
		})
		.optional(),
});
export type ScheduleRunRecord = z.infer<typeof scheduleRunRecordSchema>;
export type RunFailureKind = (typeof RUN_FAILURE_KINDS)[number];

/**
 * SCHEDULE_DISPATCH_FAILED: nothing was started (no session, no box). SCHEDULE_RUN_FAILED: a fire
 * that runs in core (a script, a release cut, a Sentry pull) ran and failed; its detail is that
 * run's own error, as the fire records it.
 */
export const SCHEDULE_REFUSAL_CODES = [
	"SCHEDULE_REFUSED",
	"SCHEDULE_DISPATCH_FAILED",
	"SCHEDULE_RUN_FAILED",
	"SCHEDULE_RECORD_NO_EVIDENCE",
	"SCHEDULE_RECORD_NOT_AN_AGENT_RUN",
	"SCHEDULE_RECORD_RUN_ENDED",
	"LEFT_WORK_BOX_ONLY",
	"LEFT_WORK_NO_FIRE",
] as const;
export type ScheduleRefusalCode = (typeof SCHEDULE_REFUSAL_CODES)[number];

export const SCHEDULE_REFUSAL_STATUSES = {
	LEFT_WORK_BOX_ONLY: 403,
	LEFT_WORK_NO_FIRE: 404,
} as const satisfies Partial<Record<ScheduleRefusalCode, 403 | 404>>;

/** Who may change a schedule: its owner with write access; anyone else needs admin, and the save takes it over. */
export function scheduleWritePermission(
	ownerId: string | null,
	actorUserId: string,
): "project.write" | "project.admin" {
	return ownerId !== null && ownerId === actorUserId
		? "project.write"
		: "project.admin";
}
