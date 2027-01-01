// The steward's contract (REQ-48, docs/proposals/steward-agent.md): the one standing read every
// screen and the chat report draw (BC-8, BC-9), the steward note written against it (BC-7), and the
// run and act records the steward leaves on an item (BC-1, BC-12). Lane A builds the read, the note
// store and every surface; lane B builds the runtime and the acts against these types alone.

import { z } from "zod";
import type { JobRetryLinks } from "./jobs.js";
import type { RefusalStatuses } from "./refusal.js";
import type { Said } from "./said.js";
import type { StandingGroup, WaitingKind, WaitingOn } from "./standing.js";
import { WAITING_KINDS } from "./standing.js";

/**
 * What a standing is read for. An issue's standing is read for its own pages and for the roll-up; a
 * workflow's for its page, which shows its step, who it waits on and what is next (REQ-68 BC-5).
 */
export const STANDING_SUBJECT_KINDS = [
	"requirement",
	"feedback",
	"issue",
	"workflow",
] as const;
export type StandingSubjectKind = (typeof STANDING_SUBJECT_KINDS)[number];

/** What a steward note is written on (BC-7): every item the standing read lists, an issue and a workflow included. */
export const STEWARD_NOTE_SUBJECT_KINDS = [
	"requirement",
	"feedback",
	"issue",
	"workflow",
] as const;
export type StewardNoteSubjectKind =
	(typeof STEWARD_NOTE_SUBJECT_KINDS)[number];

export interface StandingSubject<
	K extends StandingSubjectKind = StandingSubjectKind,
> {
	kind: K;
	id: string;
	/** REQ-n, FB-n or ISS-n. */
	key: string;
}

/**
 * Why an item is stuck (BC-5), first that holds wins, in this order:
 * - `no_owner`: a requirement nobody owns.
 * - `nobody_serves`: it waits on a party that does not exist or does not serve the project: the
 *   master where the project's master standing reads `none` or `silent`, a permission nobody holds,
 *   or a named person who is not a member.
 * - `draft_carrier`: it is carried by a draft issue, which nothing opens by itself.
 * - `blocked`: an issue a live blocker holds, or one the dispatch door refuses: something else moves
 *   first. A requirement never reads stuck by a blocked issue alone, since the blocker is read itself.
 * - `overdue`: its next act is past its due (`dueAt`, or the default `STANDING_DUE` gives).
 */
export const STUCK_CODES = [
	"no_owner",
	"nobody_serves",
	"draft_carrier",
	"blocked",
	"overdue",
] as const;
export type StuckCode = (typeof STUCK_CODES)[number];

/** Whether the project's master acts on what waits on it: `none` and `silent` read `nobody_serves`. */
export const MASTER_SERVINGS = ["serves", "none", "silent"] as const;
export type MasterServing = (typeof MASTER_SERVINGS)[number];

/** The class of act a wait names, which picks its default due where the wait carries none. */
export const STANDING_ACT_CLASSES = [
	"master_take",
	"master_plan",
	"person_decide",
	"ba_check",
	"release_cut",
	"judge",
	"run",
	"reporter",
	"queue",
	"other",
] as const;
export type StandingActClass = (typeof STANDING_ACT_CLASSES)[number];

/**
 * Working days from `since` to the default due of a wait with no due of its own; null never falls
 * due by this rule (a run holding the issue is judged by its run standing; a reporter by the
 * feedback verify window). These replace requirement-to-delivery r17 `turn`'s "untouched 21 days".
 */
export const STANDING_DUE_WORKING_DAYS: Readonly<
	Record<StandingActClass, number | null>
> = {
	/** Take an open or reopened issue, start a dispatch. */
	master_take: 1,
	/** Break down (BREAKDOWN_SLA_WORKING_DAYS), re-plan, prove an unproven BC. */
	master_plan: 2,
	/** Answer, agree, approve, accept, re-pin, promote a draft, triage. */
	person_decide: 2,
	/** The BA's acceptance check (CHECK_SLA_WORKING_DAYS). */
	ba_check: 5,
	/** Cut or approve the release once every carried issue has landed. */
	release_cut: 2,
	/** Judge a landed change. */
	judge: 1,
	run: null,
	reporter: null,
	/**
	 * Wait in the master's queue for a dispatch or a re-run: no clock. The master takes one at a time
	 * by its own order, so time in the queue is no fault; the wait reads stuck only where no master
	 * serves the project (ISS-1072).
	 */
	queue: null,
	other: 10,
};

/** A stuck reading: the rule that holds, since when, and the reason in BA words. */
export interface StuckReading {
	code: StuckCode;
	/** When the rule began to hold: the due passed, the draft carrier was routed, the master went silent. */
	since: string;
	/** One BA sentence: "ISS-498 was sent back on 2026-10-14 and no master serves this project". */
	reason: string;
	/** The issue the reading was rolled up from, where it was (BC-9); else null. */
	via: string | null;
	says: { reason: Said };
}

/**
 * What every slice's standing adds to its `attentionGroup` and `waitingOn` (BC-8): since when, by when,
 * whether it is stuck and why, and what it was rolled up from. `RequirementStanding`, the feedback
 * view's standing and `IssueStanding` each extend it, so a list, a page, the Dashboard and the chat
 * report read one set of fields and none computes its own.
 */
export interface StandingTimes {
	actClass: StandingActClass;
	/** When this wait began: the move or the write that made it true, read from the records. */
	since: string;
	/** The wait's own due, else the default `STANDING_DUE_WORKING_DAYS` gives from `since`; null where none applies. */
	dueAt: string | null;
	/** Set exactly when the slice groups it `stuck`, or on a `needs_you` row whose due has passed (the person is told, so it keeps its group). */
	stuck: StuckReading | null;
	/** The issue whose own standing this wait was rolled up from (BC-9); else null. */
	carriedBy: string | null;
	/**
	 * What a note must agree with (`standingBasisOf`), always taken from the read with no viewer (no
	 * `needs_you`, no `you`), so every viewer's page compares one basis; a note on another is stale.
	 */
	basis: string;
}

/**
 * The one standing read (BC-8): one row per open item, `GET /api/projects/:id/standings` and the
 * `forge_standing` tool, served from the same per-slice derivations the lists draw.
 */
export interface ItemStanding<G extends StandingGroup = StandingGroup>
	extends StandingTimes {
	subject: StandingSubject;
	title: string;
	/** The slice's attention group. */
	group: G;
	/** Who, act, rule, ref and their `says`; `waitingOn.dueAt` is the wait's own due, null where it has none. */
	waitingOn: WaitingOn;
	/** The current steward note, where the subject takes one (BC-7). */
	note: StewardNote | null;
}

/** The read lane B's sweep and runtime call: every open item's standing in a project, no viewer. */
export type OpenStandingsRead = (projectId: string) => Promise<ItemStanding[]>;

/** The fields a basis hashes, in order: what a steward note claims about. */
export interface StandingBasisFields {
	group: StandingGroup;
	waitingKind: WaitingKind;
	/** Who the wait names, as written with no viewer ("Master", "Minh", "ISS-12"). */
	who: string;
	/** The registry key of the act owed (`says.act.key`), so a new act is a new basis. */
	actKey: string;
	ref: string | null;
	stuckCode: StuckCode | null;
	dueAt: string | null;
	carriedBy: string | null;
}

/** The basis string of a standing: its claimable fields joined, so two reads of one standing agree. */
export function standingBasisOf(s: StandingBasisFields): string {
	return [
		s.group,
		s.waitingKind,
		s.who,
		s.actKey,
		s.ref ?? "-",
		s.stuckCode ?? "-",
		s.dueAt ?? "-",
		s.carriedBy ?? "-",
	].join("|");
}

const PERSON_KINDS: readonly WaitingKind[] = [
	"you",
	"person",
	"admins",
	"writers",
];

/**
 * The fields a basis hashes, read the same for every viewer: `needs_you` reads as the group the item
 * has for nobody in particular (`stuck`, else `waiting`), and a person's wait as `person`, never as
 * "You" or a name the viewer changes.
 */
export function basisFieldsOf(
	s: Pick<StandingTimes, "stuck" | "dueAt" | "carriedBy"> & {
		group: StandingGroup;
		waitingOn: Pick<WaitingOn, "kind" | "who" | "ref" | "says">;
	},
): StandingBasisFields {
	const person = PERSON_KINDS.includes(s.waitingOn.kind);
	return {
		group: s.group === "needs_you" ? (s.stuck ? "stuck" : "waiting") : s.group,
		waitingKind: person ? "person" : s.waitingOn.kind,
		who: person ? "person" : s.waitingOn.who,
		actKey: s.waitingOn.says.act.key,
		ref: s.waitingOn.ref,
		stuckCode: s.stuck?.code ?? null,
		dueAt: s.dueAt,
		carriedBy: s.carriedBy,
	};
}

/** What a note claims about a standing, from its basis fields: the claims the vet compares field by field. */
export function claimsOf(f: StandingBasisFields): StewardClaims {
	return {
		group: f.group,
		waitingKind: f.waitingKind,
		ref: f.ref,
		stuck: f.stuckCode !== null,
		stuckCode: f.stuckCode,
		dueAt: f.dueAt,
	};
}

/** At most this many lines, each at most this long (BC-7). */
export const STEWARD_NOTE_MAX_LINES = 2;
export const STEWARD_NOTE_LINE_MAX = 160;
export const STEWARD_NOTE_CITES_MAX = 8;

/** The records a note may cite. */
export const STEWARD_CITE_KINDS = [
	"requirement",
	"feedback",
	"issue",
	"release",
	"verdict",
	"question",
	"suggestion",
	"comment",
	"run",
	"workflow",
] as const;
export type StewardCiteKind = (typeof STEWARD_CITE_KINDS)[number];

export const stewardCiteSchema = z.strictObject({
	kind: z.enum(STEWARD_CITE_KINDS),
	/** A key (ISS-4, REQ-2, FB-9, a version) or an id (uuid) for records with no key. */
	ref: z.string().trim().min(1).max(200),
});
export type StewardCite = z.infer<typeof stewardCiteSchema>;

/** The statuses an issue moves forward through, in order: a condition "reaches X" is held once it stands at X or past it. */
const FORWARD_STATUSES = [
	"draft",
	"open",
	"reopen",
	"in_progress",
	"approved",
	"awaiting_release",
	"closed",
] as const;

const CONDITION_STATUS =
	"draft|open|reopen|in[ _-]progress|approved|awaiting[ _-]release|closed";
const CONDITION_VERB =
	"reaches|reached|reaching|is recorded at|recorded at|is at|stands at|is|are|moves to|moved to|lands at";
/** A condition on an issue's status with the word that makes it one ("when", "until", "while", "once", "after"). */
const NOTE_CONDITION = new RegExp(
	`\\b(?:when|once|after|until|while)\\s+(ISS-\\d+)\\s+(?:${CONDITION_VERB})\\s+(${CONDITION_STATUS})\\b`,
	"gi",
);
/** A condition a decision stores as its own text ("ISS-12 is recorded at awaiting_release"): the lead word is the field's. */
const BARE_CONDITION = new RegExp(
	`(ISS-\\d+)\\s+(?:${CONDITION_VERB})\\s+(${CONDITION_STATUS})\\b`,
	"gi",
);

const statusOfWords = (words: string): string =>
	words.toLowerCase().replace(/[ -]/g, "_");

/** The issue conditions a text states, each as the issue and the status it waits for; a bare text is a condition's own words. */
export function conditionsIn(
	text: string,
	bare = false,
): { ref: string; status: string }[] {
	return [...text.matchAll(bare ? BARE_CONDITION : NOTE_CONDITION)].flatMap(
		(m) =>
			m[1] && m[2]
				? [{ ref: m[1].toUpperCase(), status: statusOfWords(m[2]) }]
				: [],
	);
}

/** The issue conditions a note line states ("re-plan when ISS-12 reaches awaiting_release"), each as the issue and the status it waits for. */
export function noteConditionsOf(
	line: string,
): { ref: string; status: string }[] {
	return conditionsIn(line);
}

/** Whether `now` is the status a condition waits for, or past it, or the issue was dropped. */
function reached(now: string, status: string): boolean {
	if (now === "dropped") return true;
	const at = FORWARD_STATUSES.indexOf(now as (typeof FORWARD_STATUSES)[number]);
	return (
		at >= 0 &&
		at >= FORWARD_STATUSES.indexOf(status as (typeof FORWARD_STATUSES)[number])
	);
}

/**
 * Whether a text states a condition on an issue's status that the issue has reached, so a condition on
 * a status already reached never reads as current (REQ-43 BC-8): a steward note's line, and a
 * decision's own condition (`bare`). `statusOf` answers an issue's status by key.
 */
export function conditionPast(
	text: string,
	statusOf: (ref: string) => string | null | undefined,
	bare = false,
): boolean {
	return conditionsIn(text, bare).some(({ ref, status }) => {
		const now = statusOf(ref);
		return Boolean(now) && reached(now as string, status);
	});
}

/**
 * Whether a note states a condition that is past: it waits for an issue to reach a status, and the
 * issue now stands there, beyond it, or was dropped, so the note says what is no longer true even
 * though the item's basis never moved (REQ-43 BC-8, ISS-496). `statusOf` answers an issue's status by key.
 */
export function noteConditionPast(
	lines: readonly string[],
	statusOf: (ref: string) => string | null | undefined,
): boolean {
	return lines.some((line) => conditionPast(line, statusOf));
}

/**
 * What a note says about the standing, as fields the write's vet compares with the standing read at
 * write (BC-8): any one that disagrees refuses the write `STEWARD_NOTE_CONTRADICTS`, naming it.
 */
export const stewardClaimsSchema = z.strictObject({
	group: z.string().min(1).max(40),
	waitingKind: z.enum(WAITING_KINDS),
	/** The record the wait names (ISS-284, a version), or null where it names none. */
	ref: z.string().max(200).nullable(),
	stuck: z.boolean(),
	stuckCode: z.enum(STUCK_CODES).nullable(),
	/** The due the note's next act is by, or null where it names none. */
	dueAt: z.iso.datetime().nullable(),
});
export type StewardClaims = z.infer<typeof stewardClaimsSchema>;

/** `PUT /api/projects/:id/steward-notes/:subjectKind/:key` and the `forge_steward note` tool. */
export const stewardNoteWriteSchema = z.strictObject({
	/** Line 1: what happened and what blocks; line 2: what is next and by when. */
	lines: z
		.array(z.string().trim().min(1).max(STEWARD_NOTE_LINE_MAX))
		.min(1)
		.max(STEWARD_NOTE_MAX_LINES),
	cites: z.array(stewardCiteSchema).min(1).max(STEWARD_NOTE_CITES_MAX),
	claims: stewardClaimsSchema,
	/** The `basis` of the standing the writer read; another one now refuses `STEWARD_NOTE_STALE`. */
	basis: z.string().min(1).max(400),
	/** The steward run that wrote it; null for a person's override. */
	runId: z.uuid().nullable(),
});
export type StewardNoteWrite = z.infer<typeof stewardNoteWriteSchema>;

/** A note as every page and the chat report read it. */
export interface StewardNote {
	subject: StandingSubject<StewardNoteSubjectKind>;
	lines: string[];
	cites: StewardCite[];
	claims: StewardClaims;
	basis: string;
	/**
	 * The standing has moved since the note was written, or core has reworded the facts it was written
	 * under (`factsVersion`): no page draws it until the steward writes it again.
	 */
	stale: boolean;
	/** The steward's facts version the note was written under; null for a note written before notes recorded one. */
	factsVersion: string | null;
	writtenAt: string;
	writtenBy: { id: string; name: string | null; kind: "human" | "agent" };
	runId: string | null;
}

/**
 * The handoff events that start the steward (BC-1). Each is an outbox event: `STEWARD_TRIGGER_EVENT`
 * names the one core emits, the existing ones as they are and four new ones (`StewardEventPayloads`).
 */
export const STEWARD_TRIGGERS = [
	"requirement.agreed",
	"breakdown.proposed",
	"feedback.filed",
	"standing.stuck",
	"release.asked",
	"release.held",
	"release.shipped",
	"standing.changed",
] as const;
export type StewardTrigger = (typeof STEWARD_TRIGGERS)[number];

/** The outbox event behind each trigger, and the filter on its payload where one event serves several. */
export const STEWARD_TRIGGER_EVENT: Readonly<
	Record<StewardTrigger, { event: string; when: string | null }>
> = {
	"requirement.agreed": { event: "requirement.agreed", when: null },
	"breakdown.proposed": {
		event: "suggestion.proposed",
		when: "kind is breakdown",
	},
	"feedback.filed": { event: "feedback.filed", when: null },
	"standing.stuck": { event: "standing.stuck", when: null },
	"release.asked": {
		event: "issue.transitioned",
		when: "to is awaiting_release",
	},
	"release.held": { event: "release.held", when: null },
	"release.shipped": { event: "release.shipped", when: null },
	"standing.changed": { event: "standing.changed", when: null },
};

/** The payloads of the four outbox events this work adds; lane B registers them in `outbox-events.ts`. */
export interface StewardEventPayloads {
	/** A suggestion was proposed or revised (`suggestions/propose.ts`). */
	"suggestion.proposed": {
		projectId: string;
		suggestionId: string;
		kind: string;
		targetKind: string;
		targetId: string;
	};
	/** The standing sweep saw an item turn stuck. */
	"standing.stuck": {
		projectId: string;
		subject: StandingSubject;
		code: StuckCode;
		basis: string;
	};
	/** The standing sweep saw an item's basis move off its note's. */
	"standing.changed": {
		projectId: string;
		subject: StandingSubject;
		basis: string;
	};
	/**
	 * A release held issues back for an unearned criterion: the automatic release recorded a criteria
	 * hold on them (`release-batch/hold.ts:writeReleaseHolds`), in the hold's own transaction.
	 */
	"release.held": {
		projectId: string;
		/** The release run that held them; null for the automatic release, which holds before any run is cut. */
		runId: string | null;
		held: { issueId: string; criteria: string[] }[];
	};
}

/** What the steward does, one act per run (BC-2..BC-7, BC-10). */
export const STEWARD_ACTS = [
	"note",
	"intake_check",
	"breakdown_check",
	"triage_draft",
	"stuck_diagnosis",
	"output_check",
	"release_followthrough",
] as const;
export type StewardAct = (typeof STEWARD_ACTS)[number];

/** The acts that check a requirement before its delivery (REQ-67). */
export const STEWARD_CHECK_ACTS = [
	"intake_check",
	"breakdown_check",
] as const satisfies readonly StewardAct[];

/** Where an act runs: a core turn on the assistant's gateway, or an agent job on a runner. */
export const STEWARD_RUNTIMES = ["gateway_turn", "runner_job"] as const;
export type StewardRuntime = (typeof STEWARD_RUNTIMES)[number];

export const STEWARD_ACT_RUNTIME: Readonly<Record<StewardAct, StewardRuntime>> =
	{
		note: "gateway_turn",
		intake_check: "gateway_turn",
		breakdown_check: "gateway_turn",
		triage_draft: "runner_job",
		stuck_diagnosis: "gateway_turn",
		output_check: "gateway_turn",
		release_followthrough: "runner_job",
	};

/** Which act a trigger starts, and on which subject kind. `standing.changed` only rewrites the note. */
export const STEWARD_TRIGGER_ACT: Readonly<Record<StewardTrigger, StewardAct>> =
	{
		"requirement.agreed": "intake_check",
		"breakdown.proposed": "breakdown_check",
		"feedback.filed": "triage_draft",
		"standing.stuck": "stuck_diagnosis",
		"release.asked": "output_check",
		"release.held": "output_check",
		"release.shipped": "release_followthrough",
		"standing.changed": "note",
	};

export const STEWARD_RUN_STATES = [
	"queued",
	"running",
	"done",
	"failed",
	"skipped",
] as const;
export type StewardRunState = (typeof STEWARD_RUN_STATES)[number];

/**
 * Why a run failed: `refused`, a door refused one of its acts, which only a moved standing changes,
 * so the sweep never starts that act again on the same basis; `error`, the turn or its job did not
 * finish, which the sweep tries again an hour later.
 */
export const STEWARD_FAILURE_KINDS = ["refused", "error"] as const;
export type StewardFailureKind = (typeof STEWARD_FAILURE_KINDS)[number];

/**
 * What the steward asks a person to decide about a stuck item (REQ-48 BC-5): a set fixed by code,
 * never options the model spells, so every such question reads alike and is answered in bulk. The
 * model picks only the recommended one and says why in one line. Each kind of item has its own set:
 * - an issue (`stewardDecisionsFor`): a draft is prepared by the steward before anything is asked
 *   (its requirement linked, its criteria traced; its plan is the run's); one that then passes the
 *   issue-ready check is asked `open`, `keep` or `drop`, recommending open; one no agreed requirement
 *   fits is asked `link` (one of at most 3 candidates, each a requirement and a BC), `requirement`
 *   (start one from its feedback) or `drop`; either may be asked `merge` into a live issue it repeats.
 * - a requirement (`stewardRequirementDecisionsFor`): a draft its author does not finish is asked
 *   `merge` into a live requirement it repeats, `drop` or `keep`; a draft revision of a requirement
 *   already agreed is asked `withdraw` or `keep`, since what was agreed stays.
 * - a feedback item (`stewardFeedbackDecisionsFor`): one nobody triages is asked `keep` or `drop`
 *   (decline it); a fix its reporter does not verify is asked `verify`, `reopen` or `keep`.
 * Answering carries the act out as the answerer (`core/src/steward/decision-act.ts`). Nobody is ever
 * asked to write a plan or criteria.
 */
export const STEWARD_DECISIONS = [
	"open",
	"keep",
	"drop",
	"link",
	"requirement",
	"merge",
	"withdraw",
	"verify",
	"reopen",
] as const;
export type StewardDecision = (typeof STEWARD_DECISIONS)[number];

/** The kinds of item a steward decision is asked about, each by its own fixed set. */
export const STEWARD_DECISION_SUBJECTS = [
	"issue",
	"requirement",
	"feedback",
] as const;
export type StewardDecisionSubject = (typeof STEWARD_DECISION_SUBJECTS)[number];

/** Each decision's option id but a link's and a merge's, which name their target. */
export const STEWARD_DECISION_OPTION_IDS = {
	open: "steward.open",
	keep: "steward.keep",
	drop: "steward.drop",
	requirement: "steward.requirement",
	withdraw: "steward.withdraw",
	verify: "steward.verify",
	reopen: "steward.reopen",
} as const satisfies Record<Exclude<StewardDecision, "link" | "merge">, string>;

/** At most this many requirements a `link` question offers. */
export const STEWARD_LINK_CANDIDATES_MAX = 3;

/** A link option's id: the requirement and the BC of it the draft would deliver. */
export const stewardLinkOptionId = (requirement: string, bc: string) =>
	`steward.link:${requirement.toUpperCase()}:${bc.toUpperCase()}`;

const LINK_ID = /^steward\.link:(REQ-\d+):(BC-\d+)$/;

/** The requirement and BC a link option names, or null for any other option. */
export function stewardLinkOf(
	optionId: string | null | undefined,
): { requirement: string; bc: string } | null {
	const hit = LINK_ID.exec(optionId ?? "");
	return hit?.[1] && hit[2] ? { requirement: hit[1], bc: hit[2] } : null;
}

/** A merge option's id: the live item of the same kind the draft is folded into. */
export const stewardMergeOptionId = (into: string) =>
	`steward.merge:${into.toUpperCase()}`;

const MERGE_ID = /^steward\.merge:([A-Z][A-Z0-9]*-\d+)$/;

/** The item a merge option folds the draft into, by key, or null for any other option. */
export function stewardMergeOf(
	optionId: string | null | undefined,
): { into: string } | null {
	const hit = MERGE_ID.exec(optionId ?? "");
	return hit?.[1] ? { into: hit[1] } : null;
}

/**
 * The decisions that take the answerer's reason: a keep says until when or why, a drop why it is
 * not work, a withdraw why the draft revision goes, a reopen why the fix does not answer it.
 */
export const STEWARD_DECISIONS_WITH_REASON: readonly StewardDecision[] = [
	"keep",
	"drop",
	"withdraw",
	"reopen",
];

/** Work admitted and not yet taken: what a master would take next. */
const UNSTARTED_LIVE: readonly string[] = ["open", "reopen", "on_hold"];

/**
 * The decisions an issue owes a person, by what it is, why it reads stuck and, for a draft, whether it
 * passes the issue-ready check: a ready draft is opened, kept, dropped or merged into the live issue
 * it repeats; one not ready (no agreed requirement fits) is linked, given a new requirement, dropped
 * or merged; unstarted work no master serves is kept waiting or dropped. Any other reading names an
 * act somebody already owes (a release approval, an open question, a blocker), which the steward
 * wakes or notes and never asks about: null.
 */
export function stewardDecisionsFor(
	status: string,
	stuck: StuckCode | null,
	ready: boolean,
): readonly StewardDecision[] | null {
	if (status === "draft")
		return ready
			? ["open", "keep", "drop", "merge"]
			: ["link", "requirement", "drop", "merge"];
	if (stuck === "nobody_serves" && UNSTARTED_LIVE.includes(status))
		return ["keep", "drop"];
	return null;
}

/**
 * The decisions a requirement owes a person while a draft of it waits on its author (Requirement
 * lifecycle `draft`): a draft requirement is merged into the live one it repeats, dropped or kept; a
 * draft revision of one past draft is withdrawn or kept, since merging it elsewhere would drop what
 * was agreed. A revision proposed, or a head waiting to be agreed, is an approver's act: null.
 */
export function stewardRequirementDecisionsFor(r: {
	status: string;
	/** A revision is open as a draft. */
	draftRevision: boolean;
	/** A revision is proposed to its approver. */
	proposedRevision: boolean;
	/** The current revision, null where none was accepted yet. */
	head: number | null;
}): readonly StewardDecision[] | null {
	if (r.proposedRevision) return null;
	if (r.status === "draft" && (r.draftRevision || r.head === null))
		return ["merge", "drop", "keep"];
	if (r.draftRevision && !["dropped", "deferred"].includes(r.status))
		return ["withdraw", "keep"];
	return null;
}

/**
 * The feedback acts a triager owes: triage it, route it, triage it again. A holder of
 * `feedback.approve` takes them, which is whom the steward asks (`core/src/steward/ask-addressee.ts`).
 */
export const FEEDBACK_TRIAGE_ACTS: readonly string[] = [
	"standing.act.triageIt",
	"feedback.act.route",
	"standing.act.triageAgain",
];

/** The feedback acts its reporter owes on a shipped fix. */
const FEEDBACK_VERIFY_ACTS: readonly string[] = [
	"standing.act.verifyFix",
	"standing.act.verifyFixIn",
];

/**
 * The decisions a stuck feedback item owes a person, by the act its standing waits on: an item
 * nobody triages is kept waiting or declined; a fix its reporter does not verify is verified on
 * their behalf, reopened or kept. Any other act (a carrier's, a reporter's answer, an approver's)
 * is somebody's already: null.
 */
export function stewardFeedbackDecisionsFor(
	actKey: string,
): readonly StewardDecision[] | null {
	if (FEEDBACK_TRIAGE_ACTS.includes(actKey)) return ["keep", "drop"];
	if (FEEDBACK_VERIFY_ACTS.includes(actKey))
		return ["verify", "reopen", "keep"];
	return null;
}

/** The decision an option id names, or null for an option the steward's set does not hold. */
export function stewardDecisionOf(
	optionId: string | null | undefined,
): StewardDecision | null {
	if (stewardLinkOf(optionId)) return "link";
	if (stewardMergeOf(optionId)) return "merge";
	const hit = (
		Object.entries(STEWARD_DECISION_OPTION_IDS) as [StewardDecision, string][]
	).find(([, id]) => id === optionId);
	return hit ? hit[0] : null;
}

/** Whether a round's options are a steward decision's: every one of them is from the fixed set. */
export function isStewardDecisionQuestion(
	options: readonly { id: string }[] | undefined,
): boolean {
	return (
		(options?.length ?? 0) > 0 &&
		(options ?? []).every((o) => stewardDecisionOf(o.id) !== null)
	);
}

/** The item a decision is about, as its button and its effect line name it. */
export interface StewardDecisionItem {
	kind: StewardDecisionSubject;
	key: string;
	/** An issue at draft, or a requirement at draft (not a draft revision of an agreed one). */
	draft: boolean;
}

/** Each decision's button, as a person reads it; a draft's keep and a live item's differ. */
export function stewardDecisionLabel(
	decision: Exclude<StewardDecision, "link" | "merge">,
	item: Pick<StewardDecisionItem, "kind" | "draft">,
): string {
	switch (decision) {
		case "open":
			return "Open it: admit it for work";
		case "drop":
			return item.kind === "feedback"
				? "Decline it: it is not work"
				: "Drop it: it is not work";
		case "requirement":
			return "Start a requirement from it";
		case "withdraw":
			return "Withdraw the draft revision";
		case "verify":
			return "Verify it: the fix answers it";
		case "reopen":
			return "Reopen it: the fix does not answer it";
		case "keep":
			if (item.kind === "feedback") return "Keep it waiting";
			if (item.kind === "requirement")
				return item.draft ? "Keep it as a draft" : "Keep the draft revision";
			return item.draft ? "Keep it as a draft" : "Keep it waiting";
	}
}

/** How a merge clause names the item of the same kind it folds into. */
const SUBJECT_NOUN: Record<StewardDecisionSubject, string> = {
	issue: "issue",
	requirement: "requirement",
	feedback: "feedback item",
};

/** What one decision asks, as the clause the question joins: "open it", "merge it into another issue". */
function stewardDecisionClause(
	optionId: string,
	item: Pick<StewardDecisionItem, "kind" | "draft">,
): string | null {
	// the target is named on its button by its own words, never by its key (ISS-1006 round 2)
	if (stewardLinkOf(optionId)) return "link it to an agreed requirement";
	if (stewardMergeOf(optionId))
		return `merge it into another ${SUBJECT_NOUN[item.kind]}`;
	switch (stewardDecisionOf(optionId)) {
		case "open":
			return "open it";
		case "drop":
			return item.kind === "feedback" ? "decline it" : "drop it";
		case "requirement":
			return "start a requirement from it";
		case "withdraw":
			return "withdraw its draft revision";
		case "verify":
			return "verify the fix on its reporter's behalf";
		case "reopen":
			return "reopen it";
		case "keep":
			if (item.kind === "issue")
				return item.draft
					? "keep it as a draft"
					: "keep it waiting for a master";
			if (item.kind === "requirement")
				return item.draft ? "keep it as a draft" : "keep its draft revision";
			return "keep it waiting";
		default:
			return null;
	}
}

/**
 * The question a steward decision asks, as one plain sentence built from its options alone (REQ-48
 * r3 BC-14): "Open it, merge it into another issue, keep it as a draft, or drop it?". Neither the item's
 * title, which its page already heads, nor the recommendation, which is the decision's own field, is
 * in it, so the question asked and the question drawn from a stored round read the same.
 */
export function stewardDecisionQuestion(
	optionIds: readonly string[],
	item: Pick<StewardDecisionItem, "kind" | "draft">,
): string {
	const clauses = optionIds.flatMap((id) => {
		const c = stewardDecisionClause(id, item);
		return c ? [c] : [];
	});
	const said =
		clauses.length <= 1
			? (clauses[0] ?? "decide it")
			: clauses.length === 2
				? `${clauses[0]} or ${clauses[1]}`
				: `${clauses.slice(0, -1).join(", ")}, or ${clauses.at(-1)}`;
	return `${said.charAt(0).toUpperCase()}${said.slice(1)}?`;
}

/** How many subject words a draft and the item it merges into share at least (REQ-48 r3 BC-16). */
export const STEWARD_MERGE_SHARED_TERMS_MIN = 2;

/** The longest line a merge option carries naming what the two items are both about. */
export const STEWARD_MERGE_SHARES_MAX = 160;

const FUNCTION_WORDS: ReadonlySet<string> = new Set(
	"the and for are but not you all any can had her was one our out has his how its may new now old see two way who did get let put say she too use that with have this will your from they know want been good much some time very when come here just like long make many more only over such take than them well were what into also back after first even give most then these thing think those where which while about could would there their other should because before being cannot does doing every never nothing still through under until without again each same yet onto upon whose whom why it's isn't doesn't".split(
		" ",
	),
);

/** One word as its subject term: lower-cased, a plural or a tense taken off, so "traces" and "trace" meet. */
function termOf(word: string): string {
	const w = word.toLowerCase();
	if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
	if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
	if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
	if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss"))
		return w.slice(0, -1);
	return w;
}

/** The subject terms of a title: its words of three letters or more, function words left out. */
export function stewardSubjectTerms(text: string): string[] {
	const words = text.match(/[A-Za-z][A-Za-z0-9'-]*|\d+/g) ?? [];
	const terms = words
		.map((w) => w.replace(/'s$/i, ""))
		.filter((w) => w.length >= 3 && !FUNCTION_WORDS.has(w.toLowerCase()))
		.map(termOf);
	return [...new Set(terms)];
}

/** The subject terms two titles share, in the first title's order. */
export function stewardSharedTerms(a: string, b: string): string[] {
	const theirs = new Set(stewardSubjectTerms(b));
	return stewardSubjectTerms(a).filter((t) => theirs.has(t));
}

/**
 * A link option's button: the criterion it links to, by the criterion's own words. The requirement
 * and BC keys are its effect line's, behind the decision's Technical fold (ISS-1006 round 2: no key
 * carries the meaning of a label core builds).
 */
export const stewardLinkLabel = (text: string) =>
	`Link it to the criterion: ${text}`.slice(0, 200);

/** A merge option's button: the item it folds into, by that item's title; its key is the effect line's. */
export const stewardMergeLabel = (title: string) =>
	`Merge it into: ${title}`.slice(0, 200);

/**
 * A stored link or merge option's button as a person reads it now: a round asked before the labels
 * dropped their key ("Merge it into ISS-98: …", "Link it to REQ-9 BC-2: …") reads as one asked
 * after, the title or the criterion's words kept and the key left to the effect line. Any other
 * option's label is its own and is returned as stored.
 */
export function stewardOptionLabel(
	optionId: string,
	stored: string,
	kind: StewardDecisionSubject,
): string {
	const merge = stewardMergeOf(optionId);
	if (merge) {
		const keyed = `Merge it into ${merge.into}`;
		if (stored === keyed) return `Merge it into another ${SUBJECT_NOUN[kind]}`;
		return stored.startsWith(`${keyed}: `)
			? stewardMergeLabel(stored.slice(keyed.length + 2))
			: stored;
	}
	const link = stewardLinkOf(optionId);
	if (link) {
		const keyed = `Link it to ${link.requirement} ${link.bc}`;
		if (stored === keyed) return "Link it to an agreed requirement";
		return stored.startsWith(`${keyed}: `)
			? stewardLinkLabel(stored.slice(keyed.length + 2))
			: stored;
	}
	return stored;
}

/**
 * What answering a steward decision does to the item, said on its button in Approvals (REQ-48
 * BC-11), naming the item: never "sends this answer to the run that asked". `option` is the
 * answer's option id, which names the requirement and BC a link answer links to, or the item a
 * merge folds into.
 */
export function stewardDecisionEffect(
	decision: StewardDecision,
	item: StewardDecisionItem & { option: string; shares?: string | null },
): string {
	const { key } = item;
	const stays = "until its standing moves.";
	switch (decision) {
		case "open":
			return `Opens ${key} as you.`;
		case "keep":
			if (item.kind === "issue")
				return item.draft
					? `Keeps ${key} as a draft ${stays}`
					: `Keeps ${key} waiting for a master ${stays}`;
			return `Keeps ${key} as it is ${stays}`;
		case "drop":
			return item.kind === "feedback"
				? `Declines ${key} as you; its reporter reads your reason.`
				: `Drops ${key} as you, with your reason.`;
		case "link": {
			const to = stewardLinkOf(item.option);
			const target = to ? `${to.requirement} ${to.bc}` : "that requirement";
			return `Links ${key} to ${target} as you; its criteria follow.`;
		}
		case "requirement":
			return `Starts a requirement from ${key} as you; it stays a draft.`;
		case "merge": {
			const into = stewardMergeOf(item.option)?.into ?? "the item it repeats";
			const does =
				item.kind === "requirement"
					? `Proposes ${key} as a revision of ${into}, then drops ${key}.`
					: `Copies ${key} to ${into} as a comment, then drops ${key}.`;
			return item.shares
				? `${does} Both are about ${item.shares}`.slice(0, 300)
				: does;
		}
		case "withdraw":
			return `Withdraws ${key}'s draft revision as you, with your reason.`;
		case "verify":
			return `Verifies ${key} as you, on its reporter's behalf; the item closes.`;
		case "reopen":
			return `Reopens ${key} as you, with your reason; it goes back to triage.`;
	}
}

/** Why a run was skipped rather than run: said on the item, never silent. */
export const STEWARD_SKIP_REASONS = [
	"basis_unchanged",
	/** Retired (ISS-1255): no run waits on a daily budget now; the value names the runs skipped before, which a store keeps. */
	"budget_spent",
	"steward_off",
	"subject_ended",
	/** A filed item's triage draft not taken: the item was routed before the draft's job could start (ISS-596). */
	"triage_taken",
] as const;
export type StewardSkipReason = (typeof STEWARD_SKIP_REASONS)[number];
/** The skip reasons core still writes: every one but the retired. */
export type StewardLiveSkipReason = Exclude<StewardSkipReason, "budget_spent">;

/** A trigger starts its run within this (BC-1); events inside the debounce fold into one run. */
export const STEWARD_START_WITHIN_MS = 5 * 60_000;
export const STEWARD_DEBOUNCE_MS = 2 * 60_000;
/** A stuck item gets its diagnosis and act within this (REQ-48 "measured by"). */
export const STEWARD_STUCK_ACT_WITHIN_MS = 60 * 60_000;
/** The stuck sweep's period: an item turning stuck by time is seen within it. */
export const STANDING_SWEEP_MS = 5 * 60_000;

/**
 * A steward run as the item's page and the run log read it (BC-1). A run carries every distinct act
 * its folded triggers asked for and runs them in `STEWARD_ACTS` order; a trigger arriving while it
 * runs adds its act to `followUp`, which the run's end queues as the next run, never dropping one.
 */
export interface StewardRunView {
	id: string;
	subject: StandingSubject;
	trigger: StewardTrigger;
	/** Every trigger folded into this run, oldest first. */
	events: { trigger: StewardTrigger; outboxId: string; at: string }[];
	/** Distinct, in `STEWARD_ACTS` order. */
	actsToRun: StewardAct[];
	/** Acts asked for while this run ran: the next run's `actsToRun`. */
	followUp: StewardAct[];
	/** The standing basis the run read at start: the sweep starts no stuck diagnosis for a subject
	 *  already holding a run on the same basis, notes or none (issues take no note). */
	basis: string;
	state: StewardRunState;
	skipReason: StewardSkipReason | null;
	/** Why a `failed` run failed, naming the door, the code or the missing runner; null otherwise. */
	failure: string | null;
	/** The job a runner act ran as, or the assistant turn a gateway act ran as. */
	jobId: string | null;
	jobRetry: JobRetryLinks | null;
	turnId: string | null;
	queuedAt: string;
	startedAt: string | null;
	endedAt: string | null;
	/** What the run did, through which doors (BC-12). */
	acts: StewardActRecord[];
}

/**
 * One act through an existing door (BC-12): the door it called, what it changed, and the door that
 * undoes it, where one exists. `undo` null means a person overrides it by the record's own act.
 */
export interface StewardActRecord {
	id: string;
	runId: string;
	/** The existing route the act called, as `METHOD /api/...` with its params filled. */
	door: string;
	/** What it did, in one BA sentence. */
	did: string;
	says: { did: Said };
	/** The record it wrote (a question id, a suggestion id, a comment id, ISS-n). */
	wrote: StewardCite | null;
	undo: { door: string; body: Record<string, unknown> | null } | null;
	/** How a person overrides it on the item's page, where `undo` is null; null where a door undoes it. */
	override: string | null;
	undoneAt: string | null;
	undoneBy: string | null;
	at: string;
}

export const STEWARD_REFUSAL_CODES = [
	"STEWARD_NOTE_SUBJECT_UNKNOWN",
	"STEWARD_NOTE_TOO_LONG",
	"STEWARD_NOTE_CITE_UNKNOWN",
	"STEWARD_NOTE_CITE_MISSING",
	"STEWARD_NOTE_STALE",
	"STEWARD_NOTE_CONTRADICTS",
	"STEWARD_NOTE_FORBIDDEN",
	"STEWARD_RUN_LIVE",
	"STEWARD_RUN_UNKNOWN",
	"STEWARD_RUN_NOT_JOB",
	"STEWARD_RUN_FORBIDDEN",
	"STEWARD_ACT_UNKNOWN",
	"STEWARD_ACT_NOT_UNDOABLE",
	"STEWARD_ACT_SUPERSEDED",
	/** The same act on the same item ran its limit of times without the item's standing moving: a runaway (ISS-1255). */
	"STEWARD_ACT_REPEATED",
	"STEWARD_DECISION_REASON_REQUIRED",
	"STEWARD_DECISION_STALE",
	"STEWARD_DECISION_SUBJECT_UNKNOWN",
	"STEWARD_DECISION_FORBIDDEN",
	"STEWARD_DECISION_OPTIONS_UNKNOWN",
	/** A person's decision on an issue serving no requirement or feedback item: the master's (REQ-68 BC-4). */
	"STEWARD_DECISION_ITEM_NONE",
	"STEWARD_MERGE_TARGET_ENDED",
	"STEWARD_MERGE_HAS_DEPENDENTS",
	"STEWARD_MERGE_NOT_SAME_SUBJECT",
	"STEWARD_MERGE_SHARES_MISSING",
] as const;
export type StewardRefusalCode = (typeof STEWARD_REFUSAL_CODES)[number];

/** Codes that answer other than 422; a `_FORBIDDEN` code answers 403 unlisted. */
export const STEWARD_REFUSAL_STATUSES = {
	STEWARD_NOTE_SUBJECT_UNKNOWN: 404,
	STEWARD_NOTE_STALE: 409,
	STEWARD_RUN_LIVE: 409,
	STEWARD_RUN_UNKNOWN: 404,
	STEWARD_RUN_NOT_JOB: 409,
	STEWARD_ACT_UNKNOWN: 404,
	STEWARD_ACT_SUPERSEDED: 409,
	STEWARD_ACT_REPEATED: 409,
	STEWARD_DECISION_STALE: 409,
	STEWARD_DECISION_SUBJECT_UNKNOWN: 404,
	STEWARD_MERGE_TARGET_ENDED: 409,
	STEWARD_MERGE_HAS_DEPENDENTS: 409,
} as const satisfies RefusalStatuses<StewardRefusalCode>;

/** At most this many decisions per person in Needs you at a time (BC-11); the rest are counted, never dropped. */
export const NEEDS_YOU_PERSON_CAP = 3;
