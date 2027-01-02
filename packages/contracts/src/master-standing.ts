// one declaration of what a project master is doing (design agent-run-standing rev 1, region master,
// edge master.declared; REQ-15 BC-6, ISS-106): the runner declares its slots and opens and closes each pass,
// core stores them, and `GET /api/projects/:id/masters/standing` serves them so no screen guesses.

import { z } from "zod";
import { sessionStopSchema } from "./session-stops.js";
import {
	MASTER_PASS_MODELS,
	type MasterPassModel,
	type MasterWork,
} from "./master-verdict.js";
import { type Said, say, sayEn } from "./said.js";

/** The path a `master.wake` frame points a master at. */
export function masterCharterPath(projectId: string): string {
	return `/api/projects/${projectId}/master-charter`;
}

export const MASTER_VERBS = [
	"triage",
	"dispatch",
	"fold",
	"judge",
	"release",
	"park",
] as const;
export type MasterVerb = (typeof MASTER_VERBS)[number];

/** What started a pass: a runner nudge, or a turn the runner saw start without one. */
export const MASTER_PASS_TRIGGERS = ["nudge", "unprompted"] as const;
export type MasterPassTrigger = (typeof MASTER_PASS_TRIGGERS)[number];

/** Why a pass's turn was refused before it ran, as the master's account said it. */
export const MASTER_PASS_REFUSAL_REASONS = [
	"usage_limit",
	"rate_limit",
	"auth",
] as const;

/**
 * How a pass ended, as core judged it from the box's facts (`masters/pass-end.ts:passEnd`):
 * `turn_ended` its turn ran and ended; `abandoned_quiet` its master said nothing for the quiet bound;
 * `abandoned_restart` the daemon that opened it restarted; `abandoned_orphan` core held it open with
 * no record on the box; `session_gone` its master session is no longer the box's; `unrecorded` the box
 * could not record the open. A pass closed before core stored a reason reads `null`.
 */
export const MASTER_PASS_CLOSE_REASONS = [
	"turn_ended",
	"abandoned_quiet",
	"abandoned_restart",
	"abandoned_orphan",
	"session_gone",
	"unrecorded",
] as const;
export type MasterPassCloseReason = (typeof MASTER_PASS_CLOSE_REASONS)[number];

/**
 * `runs_out`: no pass is open, and runs this master declared are still out (`runsOut`). `busy`: no
 * pass is open and the pane's own hooks say it works, so somebody drives it by hand (ISS-951).
 */
export const MASTER_STATES = [
	"in_pass",
	"busy",
	"runs_out",
	"idle",
	"waiting_person",
	"silent",
	"none",
] as const;
export type MasterState = (typeof MASTER_STATES)[number];

const MASTER_REFUSAL_CODES = [
	"MASTER_SLOTS_UNDECLARED",
	"MASTER_PASS_ALREADY_OPEN",
	"MASTER_PASS_NOT_OPEN",
	"MASTER_SESSION_ENDED",
	"MASTER_PROJECT_ARCHIVED",
] as const;
export type MasterRefusalCode = (typeof MASTER_REFUSAL_CODES)[number];

export interface MasterRefusal {
	code: MasterRefusalCode;
	path: string;
	detail: string;
	/** The sentence `detail` was rendered from. */
	says: { detail: Said };
}

export const MASTER_JOB_PANES_MAX = 64;
/** The most subagents a box may declare it runs at once (`devices.max_subagents`, ISS-1245). */
export const MASTER_SUBAGENTS_MAX = 64;
const MASTER_PASS_LIST_MAX = 200;
const MASTER_PASS_ITEM_MAX = 200;
const MASTER_PASS_REFUSAL_MAX = 1000;
const MASTER_ISSUE_KEY_MAX = 64;
const MASTER_DIALOG_TEXT_MAX = 400;
export const MASTER_PASS_PAGE_DEFAULT = 20;
export const MASTER_PASS_PAGE_MAX = 100;

export const masterSessionRequestSchema = z.strictObject({
	projectId: z.uuid(),
	name: z.string().min(1).max(120),
	maxJobPanes: z.number().int().min(1).max(MASTER_JOB_PANES_MAX).optional(),
	/** How many subagents the box runs at once, sized to the machine (ISS-1245); a runner before it sends none. */
	maxSubagents: z.number().int().min(1).max(MASTER_SUBAGENTS_MAX).optional(),
});
export const MASTER_SESSION_SHAPE = `{ projectId: uuid, name: string (1-120), maxJobPanes: integer 1-${MASTER_JOB_PANES_MAX}, maxSubagents?: integer 1-${MASTER_SUBAGENTS_MAX} }`;

const passItem = z.string().trim().min(1).max(MASTER_PASS_ITEM_MAX);

/** An issue a pass named and did not dispatch, with the refusal that stopped it. */
export interface MasterPassSkip {
	issueKey: string;
	refusal: string;
}

export const masterPassRefusalSchema = z.strictObject({
	reason: z.enum(MASTER_PASS_REFUSAL_REASONS),
	detail: z.string().trim().min(1).max(MASTER_PASS_REFUSAL_MAX),
});
export type MasterPassRefusal = z.infer<typeof masterPassRefusalSchema>;

/**
 * Who opened the pass the box holds, as the box knows it: this daemon process; one before it, whose
 * hook counts the pass was measured against are gone; core, which named it held open when the box
 * asked to open one (`adopted`); or this process, which could not record core's answer
 * (`unrecorded`).
 */
export const MASTER_PASS_OPENERS = [
	"this_daemon",
	"earlier_daemon",
	"adopted",
	"unrecorded",
] as const;

const AGE_MS_MAX = 10 * 365 * 24 * 60 * 60_000;
const ageMs = z.number().int().min(0).max(AGE_MS_MAX);

/** What a master's pane is doing, as its hooks report it: working, idle, stopped on a permission dialog, or waiting on its subagents. */
export const MASTER_PANE_DOINGS = [
	"idle",
	"working",
	"awaiting_permission",
	"awaiting_children",
] as const;
export type MasterPaneDoing = (typeof MASTER_PANE_DOINGS)[number];

const TOKENS_MAX = 1_000_000_000_000;
const tokenCount = z.number().int().min(0).max(TOKENS_MAX);

/** What a pass's turn used, as its conversation's own assistant records count it. */
export const masterPassTokensSchema = z.strictObject({
	input: tokenCount,
	output: tokenCount,
	cacheRead: tokenCount,
	cacheCreation: tokenCount,
	/**
	 * What the pass's first model call read in (input, cache read and cache creation): a pass is a fresh
	 * session, so this is its fixed load plus the brief. Left out by a box older than this field.
	 */
	firstCall: tokenCount.optional(),
});
export type MasterPassTokens = z.infer<typeof masterPassTokensSchema>;

/** What the box holds about one open pass, for core to judge whether and how it ended. */
export const masterPassFactsSchema = z.strictObject({
	openedBy: z.enum(MASTER_PASS_OPENERS),
	/** Whether the box still serves the project under the session the pass opened in. */
	served: z.boolean(),
	openedAgoMs: ageMs,
	/** What the pane's hooks report since; null where its session has reported nothing. */
	hooks: z
		.strictObject({
			/** Turns its lead began beyond the count the pass was opened at. */
			turnsSinceOpen: z.number().int().min(0).max(100_000),
			/** Since the newest turn began; null where none has. */
			turnBeganAgoMs: ageMs.nullable(),
			doing: z.enum(MASTER_PANE_DOINGS),
			lastEventAgoMs: ageMs,
		})
		.nullable(),
	/** Since its conversation was last written, children's included; null where it cannot be read. */
	writtenAgoMs: ageMs.nullable(),
	/** The issues runs its session declared since it opened. */
	dispatched: z.array(passItem).max(MASTER_PASS_LIST_MAX),
	/** What the conversation's own records say since it opened: whether the account answered, and its newest refusal. */
	record: z.strictObject({
		worked: z.boolean(),
		refusal: masterPassRefusalSchema.nullable(),
		/** The tokens the account billed the turn, once per message (ISS-1639); absent from a box that predates it. */
		tokens: masterPassTokensSchema.optional(),
	}),
});
export type MasterPassFacts = z.infer<typeof masterPassFactsSchema>;

export const masterPassRequestSchema = z.discriminatedUnion("op", [
	z.strictObject({
		op: z.literal("open"),
		sessionId: z.uuid(),
		verb: z.enum(MASTER_VERBS),
		issueKey: z
			.string()
			.trim()
			.min(1)
			.max(MASTER_ISSUE_KEY_MAX)
			.nullable()
			.optional(),
		trigger: z.enum(MASTER_PASS_TRIGGERS).optional(),
		/** The tier the pane the pass runs in was started on, where this box knows it. */
		model: z.enum(MASTER_PASS_MODELS).optional(),
	}),
	z.strictObject({
		op: z.literal("settle"),
		sessionId: z.uuid(),
		passId: z.uuid(),
		facts: masterPassFactsSchema,
	}),
]);
export const MASTER_PASS_SHAPE = `{ op: "open", sessionId: uuid, verb: ${MASTER_VERBS.join(" | ")}, issueKey?: string | null, trigger?: ${MASTER_PASS_TRIGGERS.join(" | ")} (default nudge), model?: ${MASTER_PASS_MODELS.join(" | ")} } or { op: "settle", sessionId: uuid, passId: uuid (the id the open answered), facts: { openedBy: ${MASTER_PASS_OPENERS.join(" | ")}, served, openedAgoMs, hooks, writtenAgoMs, dispatched, record } } — see @forge/contracts/master-standing masterPassFactsSchema`;

/**
 * What the master's pane hooks say now, sent on the master's beat whether or not a pass is open
 * (ISS-951): the same facts a settle carries, so a page reads what the pane does between passes.
 */
export const masterPaneFactsSchema = z.strictObject({
	doing: z.enum(MASTER_PANE_DOINGS),
	lastEventAgoMs: ageMs,
	/** Since the newest turn began; null where none has. */
	turnBeganAgoMs: ageMs.nullable(),
	/** Since its conversation was last written, children's included; null where it cannot be read. */
	writtenAgoMs: ageMs.nullable(),
});
export type MasterPaneFacts = z.infer<typeof masterPaneFactsSchema>;

export const masterPaneRequestSchema = z.strictObject({
	sessionId: z.uuid(),
	pane: masterPaneFactsSchema,
});
export const MASTER_PANE_SHAPE = `{ sessionId: uuid, pane: { doing: ${MASTER_PANE_DOINGS.join(" | ")}, lastEventAgoMs: integer ms, turnBeganAgoMs: integer ms | null, writtenAgoMs: integer ms | null } }`;

/** What a pane report answered: whether `doing` moved from what core held before it. */
export interface MasterPaneResponse {
	sessionId: string;
	changed: boolean;
}

/**
 * The pane's latest facts as core holds them, each age turned into the time it names. `beat`: the
 * runner's beat sent them, live between passes; `pass`: the box sends no beat facts (a runner older
 * than ISS-951), so they are what its last pass settle said, as of then.
 */
export interface MasterPane {
	doing: MasterPaneDoing;
	lastEventAt: string;
	turnBeganAt: string | null;
	writtenAt: string | null;
	/** When core heard them. */
	seenAt: string;
	source: "beat" | "pass";
}

/** A dialog the master's pane stopped on, as the runner read it; `null` clears it. */
export const masterDialogRequestSchema = z.strictObject({
	sessionId: z.uuid(),
	dialog: z
		.strictObject({
			text: z.string().trim().min(1).max(MASTER_DIALOG_TEXT_MAX),
			source: z.enum(["pane", "hooks"]),
		})
		.nullable(),
	stop: sessionStopSchema.nullable().optional(),
});
export const MASTER_DIALOG_SHAPE = `{ sessionId: uuid, dialog: { text: string (1-${MASTER_DIALOG_TEXT_MAX}), source: "pane" | "hooks" } | null, stop?: { kind, text, options } | null }`;

/** What the runner last reported its master's pane stopped on. */
export interface MasterPaneDialog {
	text: string;
	source: "pane" | "hooks";
	seenAt: string;
}

/** The person a master waits on: whoever can answer at its pane. */
export interface MasterWaitingOn {
	kind: "person";
	who: string;
	act: string;
	rule: "MASTER_PANE_DIALOG";
	since: string;
	/** `who` and `act` as said (`said.ts`). */
	says: { who: Said; act: Said };
}

export interface MasterOpenPass {
	id: string;
	sessionId: string;
	verb: MasterVerb;
	startedAt: string;
	issueKey: string | null;
	trigger: MasterPassTrigger;
	/** The tier its session was started on; null for a pass opened where the box did not say. */
	model?: MasterPassModel | null;
}

/**
 * The mark on the first pass that ran after one or more passes on the same box were refused: the
 * account's real recovery, read from that pass's start. The reset the account printed is its claim
 * and says nothing here (ISS-276).
 */
export interface MasterPassRecovery {
	/** When the first refused pass of the run of refusals started. */
	refusedSince: string;
	/** How many passes were refused before this one ran. */
	refusedPasses: number;
	/** The newest refusal's reason. */
	reason: (typeof MASTER_PASS_REFUSAL_REASONS)[number];
}

export interface MasterClosedPass extends MasterOpenPass {
	endedAt: string;
	dispatched: string[];
	skipped: MasterPassSkip[];
	parked: string[];
	/** Set when the pass's turn was refused before it ran; such a pass is never idle. Its next try is the next nudge. */
	refused: MasterPassRefusal | null;
	/** Set on the first pass that ran after refused passes on the same box; null on every other. */
	recovers: MasterPassRecovery | null;
	/** How core judged it ended; null on a pass closed before core stored a reason. */
	closeReason: MasterPassCloseReason | null;
}

export type MasterPassView = MasterOpenPass | MasterClosedPass;

export interface MasterPassResponse {
	pass: MasterPassView;
}

/** What a settle answered: the pass, closed where core judged it ended, and why it stands or ended. */
export interface MasterPassSettleResponse extends MasterPassResponse {
	because: string;
}

export interface MasterSessionResponse {
	sessionId: string;
	name: string;
	created: boolean;
	maxJobPanes: number | null;
}

/** This project's subagent slots on its master's box (ISS-1245): a live slot is an open run session or a steward job. */
export interface MasterSubagentSlots {
	/** What the project may run on the box now: its share (core `devices/run-slots.ts:slotsFor`) and `lent`. */
	held: number;
	/** Of `held`, the slots lent from other projects' unused shares (`run-slots.ts:lendIdleSlots`, ISS-1552). */
	lent: number;
	/** Its run sessions holding a subagent on the box now. */
	inUse: number;
	/** The work waiting for one of its slots: admissible issues nobody has started, and steward runs
	 *  owing a runner job (ISS-1255), the one rule's demand less what is in use. */
	waiting: number;
	/** The box's declared `max_subagents`; null where its runner has not declared one. */
	capacity: number | null;
	/** Set where work waits and a slot is free: the master is not idle, it has not declared. */
	fault: string | null;
	/** The slots other projects' work on the box takes from this one, by name; null where none (ISS-2284 c31). */
	lostToOthers: MasterSlotsLost | null;
}

/** Slots a project could hold were the box its own, taken by other projects' work on it (ISS-2284 c31). */
export interface MasterSlotsLost {
	slots: number;
	sources: Array<{ projectId: string; name: string | null; inUse: number }>;
	said: string;
}

export interface MasterSlots {
	/** Job panes the box holds for pool jobs: the count `max` (devices.max_job_panes) caps. */
	inUse: number;
	max: number | null;
	/** Live run sessions the box declared (`forge-runner run declare`, a master's in-pane builders):
	 *  max_job_panes does not cap them, so they are served beside the slots, never inside them. */
	runs: number;
	undeclared: MasterRefusal | null;
	/** The project's subagent slots on the box, the one rule's answer: served on the project's own
	 *  standing read (`GET /api/projects/:id/masters/standing`), null where another read embeds it. */
	subagents: MasterSubagentSlots | null;
}

export interface MasterStanding {
	generatedAt: string;
	projectId: string;
	state: MasterState;
	sessionId: string | null;
	/** The master session's own name, as the runner declared it. */
	name: string | null;
	device: { id: string; name: string } | null;
	/**
	 * When it entered its state, by the state's own record (ISS-951): the open pass's start, the
	 * dialog's, the busy turn's, the last pass's end, the last beat of a silent master; never the
	 * session's declaration, which says nothing of what it does now.
	 */
	since: string | null;
	pass: MasterOpenPass | null;
	/** The title of the issue the open pass names, where it names one of this project's; the key is the pass's. */
	passIssueTitle: string | null;
	lastPass: MasterClosedPass | null;
	slots: MasterSlots | null;
	/** Live run sessions this project's master declared on its box (`forge-runner run declare`), still out. */
	runsOut: number;
	lastBeatAt: string | null;
	silentAfterSeconds: number;
	/** Set while state is waiting_person: the pane is stopped on a dialog only a person answers. */
	waitingOn: MasterWaitingOn | null;
	/** What the pane's hooks last said, live from its beat or as its last pass settled; null where the box never said. */
	pane: MasterPane | null;
	/** Permission dialogs the box answered (denied) for this project's panes, as its last heartbeat
	 *  counted them; null where it reported none. */
	dialogsAnswered: MasterDialogsAnswered | null;
	/** Set while core judges the pane outdated and keeps it: how long, why, and what its replacement waits on. */
	outdated: MasterOutdated | null;
}

/**
 * An outdated master core keeps rather than replaces, as its last verdict judged it. Being outdated
 * decides replacement only: the pane is still driven, and `draining` says it takes no new run so
 * that what it holds runs out and its successor is placed.
 */
export interface MasterOutdated {
	/** When core first judged this pane outdated, unbroken since. */
	since: string;
	/** Why its build or plugins are not the ones its box would place now, as the box said it. */
	why: string;
	/** Every reason its replacement waits on, as the last verdict named them. */
	heldBy: string[];
	draining: boolean;
	/** The sentences `why` and `heldBy` were rendered from; absent on a record stored before core wrote them. */
	says?: { why: Said; heldBy: Said[] };
}

/** What the box's `PermissionRequest` hook answered for a project, read off the device's gate report. */
export interface MasterDialogsAnswered {
	/** A floor where `countIsFloor`: the box keeps a bounded record, never a lifetime total. */
	count: number;
	countIsFloor: boolean;
	firstAt: string | null;
	lastAt: string | null;
	/** The newest answer as the person reads it: `denied Bash: <command>`. */
	last: string | null;
	/** The subagent that asked last; null where the pane's lead asked. */
	lastAgent: string | null;
}

export interface MasterPassList {
	generatedAt: string;
	projectId: string;
	items: MasterPassView[];
	limit: number;
	hasMore: boolean;
	next: string | null;
}

export const NO_MASTER_SLOTS = sayEn(say("overview.signal.noSlotsNote"));

/** What a project's slots line says when no live master declared slots for it, or core's refusal of a box that declared none; null when one did. */
export function slotsNoteSaid(
	standing: Pick<MasterStanding, "slots">,
): Said | null {
	if (!standing.slots) return say("overview.signal.noSlotsNote");
	return standing.slots.undeclared
		? standing.slots.undeclared.says.detail
		: null;
}

/** `slotsNoteSaid` in English. */
export function slotsNoteOf(
	standing: Pick<MasterStanding, "slots">,
): string | null {
	const s = slotsNoteSaid(standing);
	return s ? sayEn(s) : null;
}

/**
 * What `GET /api/projects/:id/masters/owed` answers (ISS-1421): the work and owed line the project's
 * master would be shown now, composed by the verdict's own read and writing nothing, so a judge reads
 * what a master owes without making the box's verdict call, which records state on the master.
 */
/** Why an open issue is on no master's line (ISS-1888): each names the gate that withholds it. */
export const MASTER_WITHHELD_CODES = [
	"POLICY_UNDECLARED",
	"POLICY_STATE_UNDECLARED",
	"ISSUE_ENTRY_NOT_RELEASED",
	"ISSUE_BLOCKED",
	"CONTRACT_WAIT_UNSETTLED",
	"PATTERN_REVIEW_PENDING",
	"ISSUE_SCOPE_HELD",
	"ISSUE_WORK_IN_FLIGHT",
	"ISSUE_NOT_LISTED",
] as const;
export type MasterWithheldCode = (typeof MASTER_WITHHELD_CODES)[number];

/** An issue a master could take by its status that the admissible line withholds, and the reason. */
export interface MasterWithheldIssue {
	issueKey: string;
	priority: string | null;
	status: string;
	code: MasterWithheldCode;
	detail: string;
}

/** A project that admits nothing to this box: its policy refusal, or the box not being bound to it. */
export interface MasterAdmissionRefusal {
	code: string;
	message: string;
}

export interface MasterOwedRead {
	generatedAt: string;
	composedAt: string;
	projectId: string;
	/** The box the line is composed for: the live master's, else the project's runner box seen last. */
	device: { id: string; name: string | null };
	/** The live master session on the project, null where none is live. */
	sessionId: string | null;
	work: Omit<MasterWork, "nudge">;
	/** Each act a release or an item waits on the master for, named by what it stands on. */
	waits: { on: string; act: string }[];
	/** Every open issue the line leaves out, each with the gate that withholds it: an empty `work.admissible` is never unexplained (ISS-1888). A decision of the master is no gate: an issue it holds is on the line with its hold (ISS-1893). */
	withheld: MasterWithheldIssue[];
	/** What the project admits nothing for on this box, named; empty where it admits its takeable statuses. */
	refused: MasterAdmissionRefusal[];
	observed: { what: string; observedAt: string | null }[];
}
