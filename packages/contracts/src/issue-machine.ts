// The issue machine: workflow `issue-lifecycle`, revision 27. A status answers only "who is
// it waiting on"; a run's step is progress inside `in_progress`, kept in `issue_work_state`. A
// landing moves no status: it records the merge, and the agent holding the issue moves it on. Work
// that landed moves to `awaiting_release` without verdicts, which are judged on the release that
// carries it (REQ-45 BC-1, BC-2). An issue closes when its criteria are met in scope: from
// `awaiting_release` by the run holding it, its merge recorded and each criterion it did not meet
// moved out on the record first, or by a release that claimed it; where its only deliverable is a
// design, once its design revisions are approved (REQ-45 BC-4). Whether its work is live is the
// release record's to say, never `closed`'s. A draft opens through the issue-ready checklist
// (`checklist-registry.ts:ISSUE_READY_CHECKLIST`). A reopen a requirement-level fail made goes back
// to the status it came from once that fail is routed past the issue (ISS-760). A draft filed for a
// merge its project owed a filing for closes on the release that already shipped that merge, straight
// from `draft`: its code landed before it was filed (ISS-774). The draft's own holder takes it
// straight to `in_progress`, through the same checklist, never passing through `open`, where a pool
// run could claim it first, and goes back to `draft` when its run ends (ISS-834).

import { ISSUE_READY_CHECKLIST } from "./checklist-registry.js";
import { CHECKLIST_GUARD } from "./checklists.js";
import type { Refusal, RefusalStatuses } from "./refusal.js";
import { defineMachine, fromEach, type MachineEdge } from "./state-machine.js";

export const ISSUE_STATUSES = [
	"draft",
	"open",
	"reopen",
	"in_progress",
	"approved",
	"needs_info",
	"on_hold",
	"awaiting_release",
	"closed",
	"dropped",
] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

/** The seventeen-status model's names the ten do not hold. Kernel input naming one is refused
 *  `ISSUE_STATUS_LEGACY`; none is mapped onto a status. */
const LEGACY_ISSUE_STATUSES = [
	"confirmed",
	"clarified",
	"waiting",
	"developed",
	"testing",
	"tested",
	"releasing",
] as const;
type LegacyIssueStatus = (typeof LEGACY_ISSUE_STATUSES)[number];
/** What a status move is refused with: the guards' codes, then the kernel's own. */
export const ISSUE_TRANSITION_REFUSAL_CODES = [
	"ILLEGAL_TRANSITION",
	"NO_HOLDER",
	"NOT_THE_HOLDER",
	"ISSUE_BLOCKED",
	"CONTRACT_WAIT_UNSETTLED",
	"PATTERN_REVIEW_PENDING",
	"PATTERN_RETURNED",
	"PATTERN_ENTRY_MISSING",
	"PLAN_REQUIRED",
	"DESIGN_RECORD_MISSING",
	"DESIGN_RECORD_INCOMPLETE",
	"PERMISSION_FORBIDDEN",
	"MERGE_NOT_RECORDED",
	"MERGE_DESIGN_ONLY",
	/** The holding run's move into awaiting_release of an issue with no live criterion: a release could not close it (ISS-1748). */
	"AWAITING_RELEASE_NO_CRITERIA",
	"CLOSE_REQUIRES_SHIPPED",
	/** A draft filed for an owed merge closes only on the release that shipped it (ISS-774). */
	"CLOSE_ONLY_BY_RELEASE",
	/** A close leaving a criterion it did not meet with no destination named for it. */
	"CLOSE_CRITERION_UNPLACED",
	/** A close of an issue with a live criterion that has no standing `pass`, or with a pending decision, open question or waiting reason on it: an allow-list, so any other verdict (a `skipped` included) holds (ISS-1538). */
	"CLOSE_LIVE_CRITERION_UNMET",
	/** A close of an issue whose criteria text holds words and no live criterion was read from it (ISS-1380). */
	"CLOSE_CRITERIA_TEXT_UNREAD",
	/** A close of an issue with no live criterion: nothing could be met, so a vacuous pass is refused (ISS-1583). */
	"CLOSE_NO_CRITERIA",
	/** `unmet` on a move whose target is not `closed`: only a close moves criteria out. */
	"UNMET_NOT_APPLICABLE",
	/** A holder's close of an issue that ships, with no release note recorded on it (ISS-1293). */
	"CLOSE_RELEASE_NOTE_MISSING",
	"DESIGN_NOT_DELIVERED",
	"TRANSITION_REASON_REQUIRED",
	"WAITING_KIND_REQUIRED",
	"VOID_REASON_REQUIRED",
	"NO_OP",
	"STALE_TRANSITION",
	"WAITING_KIND_NOT_APPLICABLE",
	"NEEDS_NOT_APPLICABLE",
	"ISSUE_ARCHIVED",
	"OPEN_QUESTIONS",
	"CHECKLIST_INCOMPLETE",
	"CHECKLIST_ANSWER_INVALID",
	"ISSUE_REOPEN_RELEASING",
	/** The move back from `reopen` (ISS-760): its reopen was not a requirement-level fail's. */
	"REOPEN_NOT_BY_REQUIREMENT_FAIL",
	/** The move back from `reopen`: one of its own criteria tracing the failed BC does not pass. */
	"REOPEN_CRITERIA_NOT_PASSING",
	/** The move back from `reopen`: no other issue owns what the failed BC lacks. */
	"REOPEN_FAIL_UNOWNED",
	/** The way back from a wrongful close or reopen (ISS-1653): the issue is not at the status the act undoes. */
	"UNDO_NOT_APPLICABLE",
	/** The way back from a wrongful reopen: the issue's latest reopen did not come from `closed`. */
	"UNDO_NOT_REOPENED_FROM_CLOSE",
	/** The edge a wrongful close's undo takes, sent through the transition door instead of the undo door. */
	"UNDO_ONLY_BY_ACT",
	/** The undo of a drop asked {@link DROP_UNDO_WINDOW_MS} or more after the issue's latest drop (ISS-2314). */
	"UNDO_WINDOW_EXPIRED",
	/** A body key the move does not take, `note` among them: named, with the keys it does (ISS-566). */
	"TRANSITION_FIELD_UNKNOWN",
	/** `cause` or `evidence` on a move whose target is not `reopen`: only a reopen names a cause (ISS-927). */
	"CAUSE_NOT_APPLICABLE",
	/** A reopen naming `cause: defect` with no `evidence`: a defect stall cites its proof (ISS-927). */
	"DEFECT_EVIDENCE_REQUIRED",
	/** `evidence` on a reopen naming no `cause`: the proof of a defect says it is one (ISS-927). */
	"DEFECT_CAUSE_REQUIRED",
	/** `evidence` in a shape it does not take: one of a verdict id, an attachment id or a live read (ISS-927). */
	"DEFECT_EVIDENCE_SHAPE",
	/** `evidence` naming a verdict or attachment that is not on this issue (ISS-927). */
	"DEFECT_EVIDENCE_NOT_FOUND",
] as const;
export type IssueTransitionRefusalCode =
	(typeof ISSUE_TRANSITION_REFUSAL_CODES)[number];
export const ISSUE_TRANSITION_REFUSAL_STATUSES = {
	NO_HOLDER: 409,
	NOT_THE_HOLDER: 403,
	STALE_TRANSITION: 409,
	CHECKLIST_ANSWER_INVALID: 400,
	ISSUE_REOPEN_RELEASING: 409,
	TRANSITION_FIELD_UNKNOWN: 400,
	DEFECT_EVIDENCE_SHAPE: 400,
	DEFECT_EVIDENCE_NOT_FOUND: 404,
} as const satisfies RefusalStatuses<IssueTransitionRefusalCode>;

type IssueStatusLegacyRefusal = Refusal & {
	code: "ISSUE_STATUS_LEGACY";
	received: LegacyIssueStatus;
	validStatuses: readonly IssueStatus[];
};

export function isLegacyIssueStatus(value: string): value is LegacyIssueStatus {
	return (LEGACY_ISSUE_STATUSES as readonly string[]).includes(value);
}

export function issueStatusLegacyRefusal(
	received: LegacyIssueStatus,
	path: string,
): IssueStatusLegacyRefusal {
	return {
		code: "ISSUE_STATUS_LEGACY",
		path,
		detail: `\`${received}\` is a legacy status and is not accepted; name one of ${ISSUE_STATUSES.join(", ")}. A run's progress inside a status is \`workState.step\`.`,
		received,
		validStatuses: ISSUE_STATUSES,
	};
}

/** The statuses an issue is born at: `open` for an actor holding `issues.admit`, else `draft`. */
export const ISSUE_INITIAL_STATUSES = [
	"draft",
	"open",
] as const satisfies readonly IssueStatus[];

/** Entering one of these carries the actor's reason. */
export const REASON_REQUIRED_STATUSES = [
	"reopen",
	"needs_info",
	"on_hold",
	"dropped",
] as const;

/** The two parks: each stores the status it left (`issue_work_state.left_status`) and returns to it. */
export const PARK_STATUSES: readonly IssueStatus[] = ["needs_info", "on_hold"];

/** Where a park is entered from, and so where its return may land. */
const PARKABLE_STATUSES: readonly IssueStatus[] = [
	"open",
	"reopen",
	"in_progress",
	"approved",
	"awaiting_release",
];

/** The issue is over, whichever exit it took. */
export const ISSUE_TERMINAL_STATUSES: readonly IssueStatus[] = [
	"closed",
	"dropped",
];

/**
 * An issue AT REST: over, or parked on a person. No run takes one, so a run declared to take one is
 * refused at declare (`issues/issue-resting.ts`; a run over issues all over takes nothing and
 * opens, ISS-576), and a run holding one is a stale declaration in core's recovery verdict
 * (`devices/run-verdict.ts:staleEnd`). One list, so the two never disagree about which statuses
 * those are (FB-273).
 */
export const ISSUE_RESTING_STATUSES: readonly IssueStatus[] = [
	...ISSUE_TERMINAL_STATUSES,
	...PARK_STATUSES,
];

/** The status an issue stands at while its release is waiting to be pressed. */
export const BASE_MERGE_STATE: IssueStatus = "awaiting_release";

/**
 * Whether a status move lands an issue's code: leaving {@link BASE_MERGE_STATE}, or reaching
 * `closed`. Memory's re-check and the lessons' invalidation both answer a landing by it.
 */
export const landsMerge = (move: { from: string; to: string }): boolean =>
	(move.from === BASE_MERGE_STATE && move.to !== BASE_MERGE_STATE) ||
	move.to === "closed";

/** The status at which an autonomous project's driver is handed the issue. */
export const AUTONOMOUS_ENTRY_STATUS: IssueStatus = "open";

/** The one park the driver may enter, and the only one a human answer restarts. */
export const AUTONOMOUS_QUESTION_STATUS: IssueStatus = "needs_info";

/** Every status an autonomous project's issue stands at while the driver works it. */
export const AUTONOMOUS_DRIVER_STATUSES: readonly IssueStatus[] = [
	"open",
	"in_progress",
	"needs_info",
	"closed",
	"dropped",
] as const;

/** What a master may start work from: the backlog, the plan checkpoint, a reopen. */
export const TAKEABLE_STATUSES: readonly IssueStatus[] = [
	"open",
	"approved",
	"reopen",
];

/** Stopped until a person answers: what Needs you and the park view both count. */
export const AWAITING_INPUT_STATUSES: readonly IssueStatus[] = ["needs_info"];

/** A run is working it right now; its step is on `issue_work_state`. */
export const ASSERTS_WORK_IN_PROGRESS: readonly IssueStatus[] = ["in_progress"];

/** Nothing is left to do on it: a job that failed against it no longer matters, and a `blocks`
 *  edge onto it is settled. */
export const ISSUE_RESOLVED_STATUSES: readonly IssueStatus[] = [
	"awaiting_release",
	"closed",
];

/** Not counted as open work in a project's totals. */
export const NON_OPEN_STATUSES: readonly IssueStatus[] = [
	"awaiting_release",
	"closed",
	"draft",
	"dropped",
];

/** A dispatch the move ends: the work left the pipeline's hands. */
export const ISSUE_DISPATCH_TERMINAL_STATUSES: readonly IssueStatus[] = [
	"awaiting_release",
	"closed",
	"dropped",
];

/** The guards the issue machine names; core implements each in `issues/transition-guards.ts`. */
export const ISSUE_GUARDS = [
	"admit",
	"holder",
	"plan_checkpoint",
	"design",
	"merged",
	"in_scope",
	"left_status",
	"unheld",
	"run_holder",
	"design_delivered",
	"not_releasing",
	"fail_routed",
	"filing_released",
	"undone",
	"drop_undone",
] as const;
export type IssueGuard = (typeof ISSUE_GUARDS)[number];

/** Filing an issue at `open`, and promoting a `draft` there, need this; without it an issue is
 *  born at `draft`. */
export const ISSUE_ADMIT_PERMISSION = "issues.admit";

const MOVE = "project.write";

/** Where a design-only issue may close from once its design revisions are approved: every live
 *  status but the two parks, which return only to the status they left, cross or drop (REQ-2 BC-9),
 *  `awaiting_release`, whose own edge to `closed` takes that delivery too, `reopen`, whose
 *  edge to `closed` is the way back (`fail_routed`), which takes it too, and `draft`, whose edge to
 *  `closed` is an owed filing's release (`filing_released`), which takes it too. */
/** How long after an issue's latest drop the drop may be undone; refused from the cutoff on (REQ-154). */
export const DROP_UNDO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Where an undone drop may return the issue straight to: the status it was dropped from, where that
 *  status is one of these. From any other (`in_progress`, whose run the drop ended, or
 *  `needs_info`, whose question the drop withdrew) it returns to `on_hold` for review (REQ-154). */
export const DROP_RESTORABLE_STATUSES: readonly IssueStatus[] = [
	"draft",
	"open",
	"reopen",
	"approved",
	"awaiting_release",
	"on_hold",
];

const DESIGN_CLOSABLE_STATUSES: readonly IssueStatus[] = [
	"open",
	"in_progress",
	"approved",
];

type IssueEdge = MachineEdge<IssueStatus> & {
	readonly guards: readonly (IssueGuard | typeof CHECKLIST_GUARD)[];
};

const sideExits = (from: IssueStatus): IssueEdge[] => [
	{
		from,
		to: "needs_info",
		act: "question.asked",
		permission: MOVE,
		guards: [],
	},
	{ from, to: "on_hold", act: "paused", permission: MOVE, guards: [] },
	{ from, to: "dropped", act: "not.work", permission: MOVE, guards: [] },
];

/** A park returns to the status it left; `left_status` refuses any other of these. */
const parkReturns = (from: IssueStatus, act: string): IssueEdge[] =>
	PARKABLE_STATUSES.map((to) => ({
		from,
		to,
		act,
		permission: MOVE,
		guards: ["left_status"],
	}));

const recovery = (
	to: IssueStatus,
	guards: readonly IssueGuard[],
): IssueEdge => ({
	from: "in_progress",
	to,
	act: "handed.back",
	permission: MOVE,
	guards: ["unheld", ...guards],
	recovery: true,
});

export const ISSUE_MACHINE = defineMachine({
	entity: "issue",
	shapes: [
		"853ac6ba",
		"23991d04",
		"5a3cd8b3",
		"07fda5db",
		"89cf83a7",
		"9ee504ee",
		"d0460eb0",
		"011aa9bf",
		"16f5e49d",
		"b65627cc",
		"a7a32987",
		"c32a2a12",
		"a346678a",
	],
	design: { flow: "issue-lifecycle", revision: 27 },
	states: ISSUE_STATUSES,
	initial: ISSUE_INITIAL_STATUSES,
	terminal: ISSUE_TERMINAL_STATUSES,
	reasonRequired: REASON_REQUIRED_STATUSES,
	edges: [
		{
			from: "draft",
			to: "open",
			act: "admitted",
			permission: ISSUE_ADMIT_PERMISSION,
			guards: ["admit", CHECKLIST_GUARD],
			checklist: ISSUE_READY_CHECKLIST.id,
		},
		{
			from: "draft",
			to: "in_progress",
			act: "run.claimed",
			permission: ISSUE_ADMIT_PERMISSION,
			guards: ["holder", "admit", CHECKLIST_GUARD],
			checklist: ISSUE_READY_CHECKLIST.id,
		},
		{
			from: "draft",
			to: "dropped",
			act: "not.work",
			permission: MOVE,
			guards: [],
		},

		{
			from: "open",
			to: "in_progress",
			act: "run.claimed",
			permission: MOVE,
			guards: ["holder"],
		},
		...sideExits("open"),

		{
			from: "reopen",
			to: "in_progress",
			act: "run.claimed",
			permission: MOVE,
			guards: ["holder"],
		},
		...sideExits("reopen"),
		// back the way it came: a requirement-level fail routed past the issue since it reopened it
		// (ISS-760); to `closed`, a design-only issue's delivered design closes it here too
		{
			from: "reopen",
			to: "awaiting_release",
			act: "fail.routed",
			permission: MOVE,
			guards: ["fail_routed", "merged"],
		},
		{
			from: "reopen",
			to: "closed",
			act: "fail.routed",
			permission: MOVE,
			guards: ["fail_routed", "merged"],
		},

		{
			from: "in_progress",
			to: "approved",
			act: "plan.recorded",
			permission: MOVE,
			guards: ["plan_checkpoint", "design"],
		},
		{
			from: "in_progress",
			to: "awaiting_release",
			act: "merged",
			permission: MOVE,
			guards: ["run_holder", "merged"],
		},
		...sideExits("in_progress"),

		{
			from: "approved",
			to: "in_progress",
			act: "run.claimed",
			permission: MOVE,
			guards: ["holder"],
		},
		...sideExits("approved"),

		// met in scope: the holding run's close, or a release's that claimed it; whether the work is
		// live is the release record's to say, never this status's
		{
			from: "awaiting_release",
			to: "closed",
			act: "met.in.scope",
			permission: MOVE,
			guards: ["in_scope", "merged"],
		},
		{
			from: "awaiting_release",
			to: "reopen",
			act: "release.failed",
			permission: MOVE,
			guards: ["not_releasing"],
		},
		...sideExits("awaiting_release"),

		...parkReturns("needs_info", "answered"),
		{
			from: "needs_info",
			to: "on_hold",
			act: "paused",
			permission: MOVE,
			guards: [],
		},
		{
			from: "needs_info",
			to: "dropped",
			act: "not.work",
			permission: MOVE,
			guards: [],
		},

		...parkReturns("on_hold", "lifted"),
		{
			from: "on_hold",
			to: "needs_info",
			act: "question.asked",
			permission: MOVE,
			guards: [],
		},
		{
			from: "on_hold",
			to: "dropped",
			act: "not.work",
			permission: MOVE,
			guards: [],
		},

		{
			from: "closed",
			to: "reopen",
			act: "returned",
			permission: MOVE,
			guards: [],
		},

		// a design-only issue's deliverable is its approved design revisions: it closes on them, and
		// from awaiting_release the `released` guard takes the same delivery as its release
		// a wrongful close undone (ISS-1653): by the undo door's named act, never from a menu; the
		// holder or an admin makes it, and the merge mark and release notes stay as the close left them
		{
			from: "closed",
			to: "awaiting_release",
			act: "close.undone",
			permission: MOVE,
			guards: ["undone", "merged"],
		},

		// a drop undone (ISS-2314): within the window, with a reason, back to the status it was dropped
		// from where that is one of DROP_RESTORABLE_STATUSES, else to `on_hold`; the guard reads which
		...DROP_RESTORABLE_STATUSES.map(
			(to): IssueEdge => ({
				from: "dropped",
				to,
				act: "drop.undone",
				permission: MOVE,
				guards: ["drop_undone"],
			}),
		),

		...fromEach(DESIGN_CLOSABLE_STATUSES, "closed", {
			act: "design.delivered",
			permission: MOVE,
			guards: ["design_delivered", "merged"],
		}),
		// a draft filed for a merge that already shipped closes on the release that carried it, which a
		// shipped-in record claims it onto (ISS-774); a design-only draft closes along it as before
		{
			from: "draft",
			to: "closed",
			act: "delivered",
			permission: MOVE,
			guards: ["filing_released", "merged"],
		},

		recovery("open", []),
		// a draft its holder took goes back to draft, never to open, where a pool run could claim it
		recovery("draft", []),
		recovery("approved", ["plan_checkpoint"]),
		recovery("reopen", []),
	],
});

/** How a move reads against the status it is offered from. */
const ISSUE_MOVE_KINDS = ["forward", "bounce", "discard"] as const;
export type IssueMoveKind = (typeof ISSUE_MOVE_KINDS)[number];

export interface IssueMove {
	to: IssueStatus;
	kind: IssueMoveKind;
	/** First of its kind after another kind: a menu draws a rule above it. */
	startsGroup: boolean;
	/** The machine refuses this move without a reason. */
	needsReason: boolean;
}

const BOUNCE_TARGETS: readonly IssueStatus[] = [
	"needs_info",
	"on_hold",
	"reopen",
];
const DISCARD_TARGETS = ISSUE_TERMINAL_STATUSES;

/**
 * The moves a person may offer from a status, read off the machine in the order it declares them:
 * a park's return to the status it left first (every parkable status when none is recorded), then
 * the status's own exits. The first move is the forward one, then the bounces, then the discards.
 * The design-only close is offered only where the issue's merge mark is design-only (`designOnly`);
 * its guard still asks that the revisions are approved.
 * The way back from a requirement-level fail's reopen (`fail_routed`) is not offered: the menu
 * cannot read the fail, and the move is made through the transition door. Nor is a draft's close
 * on an owed filing's release (`filing_released`), which the shipped-in record makes.
 */
export function issueMovesFrom(
	from: IssueStatus,
	leftStatus: IssueStatus | null,
	designOnly: boolean,
): IssueMove[] {
	const returns = ISSUE_MACHINE.edges
		.filter((e) => e.from === from && e.guards.includes("left_status"))
		.map((e) => e.to);
	const back = leftStatus ? returns.filter((to) => to === leftStatus) : returns;
	const rest = ISSUE_MACHINE.edges
		.filter(
			(e) =>
				e.from === from && !e.recovery && !e.guards.includes("left_status"),
		)
		.filter((e) => designOnly || !e.guards.includes("design_delivered"))
		// the way back from a reopen reads a requirement fail no menu holds: only the design-only
		// close it also carries is offered, to a design-only issue (ISS-760)
		.filter(
			(e) =>
				!e.guards.includes("fail_routed") || (designOnly && e.to === "closed"),
		)
		// a wrongful close's undo is the undo door's named act (ISS-1653), never a menu's; a drop's
		// undo returns to the one status its drop record names, which no menu reads (ISS-2314)
		.filter((e) => !e.guards.includes("undone") && !e.guards.includes("drop_undone"))
		// an owed filing's close is its release's, made by the shipped-in record and never from a menu
		.filter(
			(e) =>
				!e.guards.includes("filing_released") ||
				(designOnly && e.to === "closed"),
		)
		.map((e) => e.to);
	const targets = [...new Set([...back, ...rest])];
	const kindOf = (to: IssueStatus, i: number): IssueMoveKind => {
		if (i === 0 || back.includes(to)) return "forward";
		if (BOUNCE_TARGETS.includes(to)) return "bounce";
		if (DISCARD_TARGETS.includes(to)) return "discard";
		return "forward";
	};
	const typed = targets.map((to, i) => ({ to, kind: kindOf(to, i) }));
	const reason: readonly string[] = ISSUE_MACHINE.reasonRequired;
	const out: IssueMove[] = [];
	for (const kind of ISSUE_MOVE_KINDS) {
		let first = true;
		for (const t of typed) {
			if (t.kind !== kind) continue;
			out.push({
				...t,
				startsGroup: first && out.length > 0,
				needsReason: reason.includes(t.to),
			});
			first = false;
		}
	}
	return out;
}
