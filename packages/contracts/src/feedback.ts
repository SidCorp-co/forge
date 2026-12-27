// one declaration of the product feedback vocabulary (workflows feedback-lifecycle rev 2 and
// feedback-triage rev 2, ISS-59): core's table CHECKs, REST, MCP and the web import the values, the
// request schemas and the response shapes from here.

import { z } from "zod";
import {
	FEEDBACK_KINDS,
	FEEDBACK_ROUTES,
	FEEDBACK_SEVERITIES,
	type FeedbackKind,
	type FeedbackRoute,
	type FeedbackSeverity,
} from "./feedback-terms.js";
import { triageAnswersInput } from "./feedback-triage.js";
import { ISSUE_CRITERIA_MAX } from "./issue-design.js";
import type { IssueStatusTone } from "./issue-vocabulary.js";
import { PERMISSION_REFUSAL_CODES } from "./permissions.js";
import {
	REGISTRY_ISSUE_COMPLEXITIES,
	REGISTRY_ISSUE_PRIORITIES,
} from "./pipeline-registry.js";
import { REASON_LINE_MAX } from "./reason-text.js";
import type { RefusalStatuses } from "./refusal.js";
import { type Said, saidSchema } from "./said.js";
import {
	ATTENTION_LABELS,
	type AttentionGroup,
	type Standing,
	type StandingGroupLabels,
	type WaitingKind,
} from "./standing.js";
import { bodyText, titleText } from "./title-text.js";
import { type NodeRef, nodeRefSchema } from "./workflow-health.js";
import {
	WRITTEN_LANG_SHAPE,
	type WrittenLang,
	writtenLangSchema,
} from "./written-lang.js";

export {
	FEEDBACK_KIND_LABELS,
	FEEDBACK_KINDS,
	FEEDBACK_ROUTE_LABELS,
	FEEDBACK_ROUTES,
	FEEDBACK_SEVERITIES,
	FEEDBACK_SEVERITY_LABELS,
	type FeedbackKind,
	type FeedbackRoute,
	type FeedbackSeverity,
} from "./feedback-terms.js";

import type { StandingTimes } from "./steward.js";

/** The stored statuses: each is a person's decision. `planned` and `resolved` are read, never stored (Q1). */
export const FEEDBACK_STATUSES = [
	"new",
	"triaged",
	"reopened",
	"verified",
	"declined",
] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

/** What a reader sees: the stored status, with `triaged` read as planned or resolved from the linked work. */
export const FEEDBACK_PHASES = [
	"new",
	"triaged",
	"planned",
	"resolved",
	"reopened",
	"verified",
	"declined",
] as const;
export type FeedbackPhase = (typeof FEEDBACK_PHASES)[number];

/**
 * Whether an item counts as a report of its own: a duplicate reads its original's phase and wait,
 * and is counted under that original, never beside it (REQ-66 BC-3: one report per root).
 */
export const countsAsReport = (f: {
	route: { route: string } | null;
}): boolean => f.route?.route !== "duplicate";

/** The phases a person still has to triage: never routed, or sent back by the reporter. */
export const FEEDBACK_UNTRIAGED_PHASES = [
	"new",
	"reopened",
] as const satisfies readonly FeedbackPhase[];

/**
 * What one item is about: an exclusive arc of six foreign keys, or a screen named in words; core
 * alone files against a contract version (E3). An `endpoint` is a route, tool or command the project
 * serves: an element of the current version of an openapi, mcp-tools or cli contract it provides
 * (ISS-279, ISS-594).
 */
export const FEEDBACK_TARGET_TYPES = [
	"requirement",
	"issue",
	"release",
	"workflow",
	"contract",
	"endpoint",
	"mockup",
	"screen",
] as const;
export type FeedbackTargetType = (typeof FEEDBACK_TARGET_TYPES)[number];

/** What triage may decide (requirement-to-delivery step `triage`): a stored route, or decline, which
 *  is its own act and status and never a route column value. */
export const FEEDBACK_TRIAGE_ROUTES = [...FEEDBACK_ROUTES, "decline"] as const;
export type FeedbackTriageRoute = (typeof FEEDBACK_TRIAGE_ROUTES)[number];

/** One row per decision on an item, insert-only, so a re-triage keeps the history (docs/patterns/core-module.md "Records and events"). */
export const FEEDBACK_DECISIONS = [
	"triaged",
	"declined",
	"verified",
	"reopened",
	/** The reporter's one reply to an answer, with its evidence: the item goes back to triage (REQ-47 BC-12). */
	"replied",
	"redacted",
	"promoted",
	"routed",
	"retargeted",
	"accepted",
	"snoozed",
] as const;
export type FeedbackDecision = (typeof FEEDBACK_DECISIONS)[number];

/** Who a row waits on, as the list groups it for the viewer: the shared vocabulary (FB-583), with no
 *  `deferred`, which an item never is. A declined item is `dropped`, never Done. */
export const FEEDBACK_ATTENTION_GROUPS = [
	"needs_you",
	"running",
	"queued",
	"overdue",
	"waiting",
	"done",
	"dropped",
] as const satisfies readonly AttentionGroup[];
export type FeedbackAttentionGroup = (typeof FEEDBACK_ATTENTION_GROUPS)[number];

export const FEEDBACK_PHASE_LABELS: Record<FeedbackPhase, string> = {
	new: "New",
	triaged: "Triaged",
	planned: "Planned",
	resolved: "Resolved",
	reopened: "Reopened",
	verified: "Verified",
	declined: "Declined",
};

export const FEEDBACK_DECISION_LABELS: Record<FeedbackDecision, string> = {
	triaged: "Triaged",
	declined: "Declined",
	verified: "Verified",
	reopened: "Reopened",
	replied: "Replied",
	redacted: "Reporter data deleted",
	routed: "Route written",
	promoted: "Promoted from an agent report",
	retargeted: "Target changed",
	accepted: "Accepted",
	snoozed: "Snoozed",
};

export const FEEDBACK_TARGET_LABELS: Record<FeedbackTargetType, string> = {
	requirement: "Requirement",
	issue: "Issue",
	release: "Release",
	workflow: "Workflow",
	contract: "Contract version",
	endpoint: "Route, tool or command",
	mockup: "Mockup",
	screen: "Screen",
};

export const FEEDBACK_ATTENTION_LABELS: StandingGroupLabels<FeedbackAttentionGroup> =
	{
		needs_you: ATTENTION_LABELS.needs_you,
		running: ATTENTION_LABELS.running,
		queued: ATTENTION_LABELS.queued,
		overdue: ATTENTION_LABELS.overdue,
		waiting: ATTENTION_LABELS.waiting,
		done: ATTENTION_LABELS.done,
		dropped: ATTENTION_LABELS.dropped,
	};

/**
 * The one word a feedback row's chip says (FB-583): new until something carries it, planned while it
 * is carried, running while its carrier works, done once it shipped or was confirmed, declined where
 * it was refused. A resolved item is done: the shipped carrier is its verify (owner 2026-11-08), and
 * nothing waits on its reporter.
 */
export const FEEDBACK_ROW_CHIPS = [
	"new",
	"planned",
	"running",
	"done",
	"declined",
] as const;
export type FeedbackRowChip = (typeof FEEDBACK_ROW_CHIPS)[number];

export const FEEDBACK_ROW_CHIP_LABELS: Record<FeedbackRowChip, string> = {
	new: "New",
	planned: "Planned",
	running: "Running",
	done: "Done",
	declined: "Declined",
};

export const FEEDBACK_ROW_CHIP_TONES: Record<FeedbackRowChip, IssueStatusTone> =
	{
		new: "neutral",
		planned: "ready",
		running: "run",
		done: "done",
		declined: "neutral",
	};

export const FEEDBACK_PHASE_TONES: Record<FeedbackPhase, IssueStatusTone> = {
	new: "you",
	triaged: "you",
	planned: "run",
	resolved: "neutral",
	reopened: "err",
	verified: "done",
	declined: "done",
};

/** The mark each phase badge draws in its dot's place, so a phase is not told by colour alone. */
export const FEEDBACK_PHASE_GLYPHS: Record<FeedbackPhase, string> = {
	new: "●",
	triaged: "◐",
	planned: "→",
	resolved: "✓",
	reopened: "↺",
	verified: "✓",
	declined: "×",
};

export const FEEDBACK_PHASE_HINTS: Record<FeedbackPhase, string> = {
	new: "new: not triaged; a person picks a route",
	triaged: "triaged: the route's carrier died, and a person routes it again",
	planned: "planned: an issue, revision or requirement carries it",
	resolved:
		"resolved: the linked work shipped; waiting on the reporter to verify",
	reopened: "reopened: the reporter says it is not fixed; back to triage",
	verified: "verified: a person confirmed the fix; never automatic",
	declined: "declined: not doing it, with a reason",
};

export const FEEDBACK_SEVERITY_TONES: Record<
	FeedbackSeverity,
	IssueStatusTone
> = {
	low: "neutral",
	medium: "neutral",
	high: "you",
	critical: "err",
};

/**
 * How long a resolved item waits for someone to confirm the fix before Forge verifies it itself
 * (owner, 2026-10-07): the project's `feedback.verifyWindowDays`, whole days inside these bounds.
 */
export const FEEDBACK_VERIFY_WINDOW = {
	defaultDays: 7,
	minDays: 1,
	maxDays: 90,
} as const;

/** Field limits a feedback write is held to. */
export const FEEDBACK_LIMITS = {
	title: 300,
	body: 20_000,
	whereSeen: 500,
	reason: 4_000,
	/** A recording's cause or fix, as a triage carries it (REQ-41 BC-19): a short form, not an essay. */
	diagnosis: 1_000,
	answer: 10_000,
	/** The issues one issue route names at most. */
	carriers: 50,
	attachmentBytes: 5 * 1024 * 1024,
	attachmentsPerItem: 10,
	/** The longest a snooze may run: past it the item is not parked, it is forgotten. */
	snoozeDays: 365,
	message: 4_000,
	signalKey: 200,
	/** The longest a confirm wait may run (ISS-902): past it the item is not waiting, it is forgotten. */
	confirmWaitDays: 30,
	/** A confirm wait's reason: one line a person reads on the item, not an essay. */
	confirmWaitReason: 500,
	submitKey: 200,
} as const;

/**
 * What a confirm wait may wait on besides its date (ISS-902): `room_message`, a member's next message
 * in the room thread the wait names, or the one the item was recorded from (ISS-1038), which Forge
 * records as it arrives. A message in any other thread or room leaves the wait standing.
 */
export const FEEDBACK_CONFIRM_WAIT_ON = ["room_message"] as const;
export type FeedbackConfirmWaitOn = (typeof FEEDBACK_CONFIRM_WAIT_ON)[number];

/** Every refusal a feedback write answers with, by name. Who-may-act codes end `_FORBIDDEN`. */
export const FEEDBACK_REFUSAL_CODES = [
	"FEEDBACK_REFUSED",
	"FEEDBACK_TARGET_UNKNOWN",
	"FEEDBACK_TARGET_NOT_IN_PROJECT",
	"FEEDBACK_TARGET_NOT_ONE",
	"FEEDBACK_SCREEN_TWICE",
	"FEEDBACK_SUBMIT_KEY_REUSED",
	"FEEDBACK_TARGET_UNCHANGED",
	"FEEDBACK_TARGET_CORE_FILED",
	"FEEDBACK_ROUTE_TARGET_MISMATCH",
	"FEEDBACK_ROUTE_INCOMPLETE",
	/** A contract change that names no provider contract version has no upgrade issue to wait on; the triage `kind` correction is the way out (ISS-1578). */
	"FEEDBACK_CONTRACT_UNNAMED",
	"FEEDBACK_CARRIER_REPEATED",
	/** A triage naming the route and carriers the item already stands on writes nothing (ISS-833). */
	"FEEDBACK_TRIAGE_UNCHANGED",
	"FEEDBACK_ISSUE_STANDING",
	"FEEDBACK_ANSWER_MISSING",
	"FEEDBACK_DECLINE_REASON_REQUIRED",
	"FEEDBACK_REOPEN_REASON_REQUIRED",
	/** The item is already back with the triager since a reopen or reply: one reply per answer (REQ-47 BC-12). */
	"FEEDBACK_REPLY_SPENT",
	/** A person's web session names or titles no issue in a triage: the agents file and link it (REQ-68 BC-6). */
	"FEEDBACK_ISSUE_ACT_FORBIDDEN",
	/** A reply answers an answer; the item's standing route is none (REQ-47 BC-12). */
	"FEEDBACK_REPLY_NO_ANSWER",
	/** An answer to a reopened item names the reopen or reply it answers in `inReplyTo` (REQ-47 BC-13). */
	"FEEDBACK_ANSWER_UNADDRESSED",
	/** `inReplyTo` names no reopen or reply standing on the item now (REQ-47 BC-13). */
	"FEEDBACK_ANSWER_STALE",
	/** An agent confirms or reopens a fix only with what it ran and saw (REQ-66 BC-8). */
	"FEEDBACK_EVIDENCE_REQUIRED",
	/** A triage's `reproduced` names no attempt: a recording of the item, or what was tried and seen (REQ-66 BC-5). */
	"FEEDBACK_REPRODUCTION_EMPTY",
	"FEEDBACK_DUPLICATE_CHAIN",
	"FEEDBACK_DUPLICATE_SELF",
	"FEEDBACK_DUPLICATE_OF_DECLINED",
	"FEEDBACK_SNOOZE_PAST",
	"FEEDBACK_SNOOZE_TOO_FAR",
	"FEEDBACK_SNOOZE_REASON_REQUIRED",
	/** A confirm wait says why the item waits; none is refused (ISS-902). */
	"FEEDBACK_CONFIRM_WAIT_REASON_REQUIRED",
	"FEEDBACK_CONFIRM_WAIT_PAST",
	"FEEDBACK_CONFIRM_WAIT_TOO_FAR",
	/** Only a shipped item an agent reported owes a confirm, so only one may wait on it. */
	"FEEDBACK_CONFIRM_WAIT_NOT_OWED",
	/** Only the agent that reported it, or the master of the project it reported from, sets its wait. */
	"FEEDBACK_CONFIRM_WAIT_FORBIDDEN",
	/** A wait on a room message names no thread, and the item was recorded from none Forge knows (ISS-1038). */
	"FEEDBACK_CONFIRM_WAIT_NO_THREAD",
	/** The room and thread a wait names: one without the other, without `on: room_message`, or no room of the project (ISS-1038). */
	"FEEDBACK_CONFIRM_WAIT_ROOM",
	"FEEDBACK_MESSAGE_EMPTY",
	"FEEDBACK_MESSAGE_NO_RECIPIENT",
	"FEEDBACK_RELAY_NOT_TO_REPORTERS",
	"FEEDBACK_ALREADY_TOLD",
	"FEEDBACK_STATUS_INVALID",
	"FEEDBACK_NOT_RESOLVED",
	/** Its carrier shipped with a criterion whose latest verdict is `fail`: nothing verifies it (ISS-1159). */
	"FEEDBACK_CARRIER_FAILED",
	"FEEDBACK_VERIFY_ASK_SELF",
	"FEEDBACK_ALREADY_REDACTED",
	/** A redaction would delete a mockup another item is filed about (REQ-49 BC-4): retarget that item first. */
	"FEEDBACK_REDACT_MOCKUP_TARGETED",
	"FEEDBACK_CLARIFICATION_CLOSED",
	/** The item already holds the most attachments it keeps. */
	"FEEDBACK_ATTACHMENTS_FULL",
	/** An attachment id the item does not hold (ISS-1327). */
	"FEEDBACK_ATTACHMENT_UNKNOWN",
	/** Deleting one attachment says why, on the item's record (ISS-1327). */
	"FEEDBACK_ATTACHMENT_REASON_REQUIRED",
	/** Storage did not delete the attachment's bytes, so the attachment is kept and nothing deleted. */
	"FEEDBACK_ATTACHMENT_STORAGE_KEPT",
	// an attachment's bytes, refused under the names every attachment write uses (`attachments.ts`)
	"EMPTY_FILE",
	"FILE_TOO_LARGE",
	"MIME_NOT_ALLOWED",
	/** A report the agent could not read for its kind, and the reporter named none (REQ-66 BC-1). */
	"FEEDBACK_KIND_NEEDED",
	/** A diagnosis rides only the issue route, and names a recording of this item (REQ-41 BC-19). */
	"FEEDBACK_DIAGNOSIS_INVALID",
	/** A violated criterion that is not "none", not a REQ-n BC-m standing now, or not of the item's requirement. */
	"FEEDBACK_CRITERION_INVALID",
	// the triage checklist (Feedback lifecycle r14 triage-check), refused on its question's path
	"CHECKLIST_INCOMPLETE",
	"CHECKLIST_ANSWER_INVALID",
	...PERMISSION_REFUSAL_CODES,
	"FEEDBACK_SEARCH_WITHHELD",
	"FEEDBACK_NODE_NEEDS_WORKFLOW",
	"WORKFLOW_NODE_UNKNOWN",
	"WORKFLOW_NODE_AMBIGUOUS",
	// a contract change routed to an issue writes its contract wait there (requirement-to-delivery triage)
	"CONTRACT_WAIT_DUPLICATE",
	"CONTRACT_WAIT_ISSUE_FINISHED",
] as const;
export type FeedbackRefusalCode = (typeof FEEDBACK_REFUSAL_CODES)[number];

export const FEEDBACK_REFUSAL_STATUSES = {
	FEEDBACK_ATTACHMENT_STORAGE_KEPT: 503,
} as const satisfies RefusalStatuses<FeedbackRefusalCode>;

export interface FeedbackRefusal {
	code: FeedbackRefusalCode;
	path: string;
	detail: string;
}

const ref = z.string().trim().min(1).max(200);
const reason = z.string().max(FEEDBACK_LIMITS.reason);

/** The contract types whose elements are routes, tools or commands a project serves, and so an `endpoint` target. */
export const FEEDBACK_ENDPOINT_CONTRACT_TYPES = [
	"openapi",
	"mcp-tools",
	"cli",
] as const;
export type FeedbackEndpointContractType =
	(typeof FEEDBACK_ENDPOINT_CONTRACT_TYPES)[number];

/** The target fields a create names exactly one of (FEEDBACK_TARGET_NOT_ONE otherwise). */
const feedbackTargetFields = {
	requirement: ref.optional(),
	issue: ref.optional(),
	release: ref.optional(),
	workflow: ref.optional(),
	/** A route (`METHOD /path`), tool or command (`<program> <command>`) the project serves, bare or as `<contract>:<element>`. */
	endpoint: z.string().trim().min(1).max(FEEDBACK_LIMITS.whereSeen).optional(),
	/** A mockup (MK-n) of this project the item is about (REQ-49 BC-4). */
	mockup: ref.optional(),
	screen: z.string().trim().min(1).max(FEEDBACK_LIMITS.whereSeen).optional(),
	/** With a workflow target, the one step or edge of it the item is about (REQ-17 BC-11). */
	node: nodeRefSchema.optional(),
};

/** The kinds a person reports; `contract_change` is core's own. */
export const FEEDBACK_REPORT_KINDS = [
	"bug",
	"change_request",
	"question",
	"idea",
] as const satisfies readonly Exclude<FeedbackKind, "contract_change">[];
export type FeedbackReportKind = (typeof FEEDBACK_REPORT_KINDS)[number];

/** `POST /api/projects/:id/feedback`: a person or agent files the kinds a person reports, never core's own `contract_change` (ISS-1578). */
export const createFeedbackRequestSchema = z.strictObject({
	kind: z.enum(FEEDBACK_REPORT_KINDS),
	severity: z.enum(FEEDBACK_SEVERITIES).optional(),
	title: titleText(FEEDBACK_LIMITS.title),
	body: bodyText(FEEDBACK_LIMITS.body).optional(),
	whereSeen: z.string().trim().max(FEEDBACK_LIMITS.whereSeen).optional(),
	/** The language the title and body are written in; absent, the writer's own (`@forge/contracts/written-lang`). */
	writtenLang: writtenLangSchema.optional(),
	submitKey: z.string().trim().min(1).max(FEEDBACK_LIMITS.submitKey).optional(),
	signalKey: z.string().trim().min(1).max(FEEDBACK_LIMITS.signalKey).optional(),
	...feedbackTargetFields,
});
export type CreateFeedbackRequest = z.infer<typeof createFeedbackRequestSchema>;
export const CREATE_FEEDBACK_SHAPE = `{ kind: ${FEEDBACK_REPORT_KINDS.join(" | ")}, title, body?, severity?: ${FEEDBACK_SEVERITIES.join(" | ")}, whereSeen?, submitKey?, signalKey?, exactly one of requirement | issue | release | workflow | endpoint | mockup | screen, node?: { step } | { edge: { from, to, label? } } (with workflow only), ${WRITTEN_LANG_SHAPE} }`;

/**
 * A screenshot taken on the page a report was made from. `redacted` is the reporter's word that
 * nothing personal shows in it (they blacked it out, or there was none): on a project that redacts,
 * only such a screenshot reaches a model, since no scrubber reads an image (REQ-66 BC-7).
 */
export const feedbackScreenshotSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	mime: z.string().trim().min(1).max(100),
	contentBase64: z.string().min(1),
	redacted: z.boolean(),
});
export type FeedbackScreenshot = z.infer<typeof feedbackScreenshotSchema>;

/**
 * `POST /api/projects/:id/feedback/report` (REQ-66 BC-1): one sentence and a screenshot, filed as the
 * person into the project. The agent fills the kind and severity and names the open item it repeats,
 * which it then joins as an occurrence (BC-3); the target is the page it was seen on. `kind` is the
 * reporter's own where the agent could not read it (`FEEDBACK_KIND_NEEDED`). An intake key's report
 * answers at once and is read after (ISS-1984): it is filed under `kind` or a provisional `idea`, joins
 * only a word-for-word repeat, and never refuses for a missing model.
 */
export const feedbackReportRequestSchema = z.strictObject({
	said: titleText(FEEDBACK_LIMITS.title),
	whereSeen: z.string().trim().min(1).max(FEEDBACK_LIMITS.whereSeen),
	kind: z.enum(FEEDBACK_REPORT_KINDS).optional(),
	screenshot: feedbackScreenshotSchema.optional(),
	writtenLang: writtenLangSchema.optional(),
});
export type FeedbackReportRequest = z.infer<typeof feedbackReportRequestSchema>;
/** What a report answers: the item it filed or joined, and how its screenshot fared. */
export interface FeedbackReportResponse {
	feedback: FeedbackView;
	/** False where the report joined an open item as an occurrence (REQ-66 BC-3). */
	created: boolean;
	/** Whose the kind and severity are: the agent's reading of the sentence, or the reporter's own. */
	filledBy: "agent" | "reporter";
	screenshot:
		| { state: "kept" | "none" }
		/** Joined an item that already holds the most attachments it keeps: the report stands without it. */
		| { state: "not_kept"; why: string };
}

export const FEEDBACK_REPORT_SHAPE = `{ said, whereSeen, kind?: ${FEEDBACK_REPORT_KINDS.join(" | ")}, screenshot?: { name, mime, contentBase64, redacted }, ${WRITTEN_LANG_SHAPE} }`;

const carrierFields = {
	/** One issue that carries the route, or every one of them as a list (ISS-265). */
	issue: z
		.union([ref, z.array(ref).min(1).max(FEEDBACK_LIMITS.carriers)])
		.optional(),
	createIssue: z
		.strictObject({
			title: titleText(FEEDBACK_LIMITS.title).optional(),
			description: z.string().max(FEEDBACK_LIMITS.body).optional(),
			/** The filed issue's bands; absent, priority follows the severity and category the kind. */
			complexity: z.enum(REGISTRY_ISSUE_COMPLEXITIES).optional(),
			category: z.string().trim().min(1).max(100).optional(),
			priority: z.enum(REGISTRY_ISSUE_PRIORITIES).optional(),
			/** The draft's typed criteria, numbered in order as `PUT /api/issues/:id/criteria` numbers them (ISS-1426). */
			criteria: z
				.array(
					z.strictObject({ statement: z.string().trim().min(1).max(10_000) }),
				)
				.max(ISSUE_CRITERIA_MAX)
				.optional(),
		})
		.optional(),
	suggestion: z.uuid().optional(),
	requirement: ref.optional(),
	title: titleText(FEEDBACK_LIMITS.title).optional(),
	answer: z.string().max(FEEDBACK_LIMITS.answer).optional(),
	/**
	 * Route answer, on a reopened item: the id of the reopen or reply it answers, the item's latest
	 * decision (REQ-47 BC-13). A reopened item takes no answer without it.
	 */
	inReplyTo: z.uuid().optional(),
	duplicateOf: ref.optional(),
	note: z.string().max(FEEDBACK_LIMITS.reason).optional(),
};

/**
 * A route as a person picks it, or as a `feedback_triage` suggestion carries it, written in the
 * triage act with what carries it: issue: `issue` links one existing issue or a list of them,
 * `createIssue` (or neither) files a draft; revision: `suggestion` names a revision_diff
 * suggestion; new_requirement: `requirement` names a draft, `title` starts one; answer: `answer`.
 * duplicate names its root (`duplicateOf`), and decline its reason (`note`).
 */
/**
 * What a reproduce recording shows went wrong, and the fix it points to (REQ-41 BC-19), read from the
 * recording's timeline (`./reproduce.ts:timelineOf`), never its raw events. It rides the issue route:
 * the issue it files carries the cause and the fix, and its run builds the fix the reporter then
 * confirms in that issue's preview (BC-20).
 */
export const recordingDiagnosisSchema = z.strictObject({
	/** The recording of this item the cause was read from: the reproduction evidence. */
	recording: z.uuid(),
	cause: z.string().trim().min(1).max(FEEDBACK_LIMITS.diagnosis),
	fix: z.string().trim().min(1).max(FEEDBACK_LIMITS.diagnosis),
});
export type RecordingDiagnosis = z.infer<typeof recordingDiagnosisSchema>;

/**
 * A triage: the route it takes (absent in the short form, which takes the issue route), what carries
 * it, the kind corrected where the reporter's was wrong, and the triager's answers to the triage
 * checklist (`checklist-registry.ts:FEEDBACK_TRIAGE_CHECKLIST`). A decline is the act that takes no
 * answers, only its reason.
 */
export const feedbackTriageSchema = z.strictObject({
	route: z.enum(FEEDBACK_TRIAGE_ROUTES).optional(),
	...carrierFields,
	kind: z.enum(FEEDBACK_KINDS).optional(),
	// handed to the checklist as sent, which refuses a wrong one by name on its question's path at
	// every door; the contract publishes the shape the checklist derives
	answers: z.unknown().meta(triageAnswersInput()).optional(),
	/** Route issue only (FEEDBACK_DIAGNOSIS_INVALID otherwise). */
	diagnosis: recordingDiagnosisSchema.optional(),
});
export type FeedbackTriage = z.infer<typeof feedbackTriageSchema>;
export const FEEDBACK_TRIAGE_SHAPE = `{ route?: ${FEEDBACK_TRIAGE_ROUTES.join(" | ")}, answers?: { criterion: REQ-n BC-m | none, severity: ${FEEDBACK_SEVERITIES.join(" | ")}, reproduced }, issue?: ISS-n | [ISS-n, …] | createIssue?: { title?, description?, complexity?, category?, priority?, criteria?: [{ statement }] } | suggestion? | requirement? | title? | answer?, inReplyTo? (answer to a reopened item: the reopen or reply it answers) | duplicateOf?, kind?, note? (decline: the reason, and no answers), diagnosis?: { recording, cause, fix } (issue only) }`;

/** Stamped by core on a `feedback_triage` suggestion: the nearest item, or why dedup did not run. */
export const feedbackDedupSchema = z.strictObject({
	ran: z.boolean(),
	nearest: z.string().nullable(),
	similarity: z.number().min(-1).max(1).optional(),
	why: z.string().max(REASON_LINE_MAX).optional(),
	/** `why` as said (`said.ts`); absent on a payload stamped before core said it. */
	says: z.strictObject({ why: saidSchema }).optional(),
});
export type FeedbackDedup = z.infer<typeof feedbackDedupSchema>;

/**
 * `POST …/feedback/:fb/retarget`: what the item is about, corrected by a holder of feedback.approve.
 * Exactly one target, resolved and refused as at create; `reason` is the approver's note.
 */
export const feedbackRetargetRequestSchema = z.strictObject({
	...feedbackTargetFields,
	reason: reason.optional(),
});
export type FeedbackRetargetRequest = z.infer<
	typeof feedbackRetargetRequestSchema
>;
export const FEEDBACK_RETARGET_SHAPE =
	"{ exactly one of requirement | issue | release | workflow | endpoint | screen, node?: { step } | { edge: { from, to, label? } } (with workflow only), reason? }";

/** `POST …/feedback/:fb/reopen`: the reason the reporter gives. */
export const feedbackReasonRequestSchema = z.strictObject({ reason });
export const FEEDBACK_REASON_SHAPE = "{ reason } says why";

/** `POST …/feedback/:fb/verify`. */
export const feedbackVerifyRequestSchema = z.strictObject({
	note: z.string().max(FEEDBACK_LIMITS.reason).optional(),
});
export const FEEDBACK_VERIFY_SHAPE = "{ note? }";

/** `POST …/feedback/:fb/snooze`: parked out of New until `until`, with the reason a triager reads on return. */
export const feedbackSnoozeRequestSchema = z.strictObject({
	until: z.iso.datetime({ offset: true }),
	reason,
});
export const FEEDBACK_SNOOZE_SHAPE = "{ until: ISO 8601 date-time, reason }";

/**
 * `POST …/feedback/:fb/confirm-wait` and `POST /api/forge/feedback/:key/confirm-wait` (ISS-902): the
 * confirm a shipped agent-reported item owes waits until `until`, or until `on` happens first, for
 * `reason`. `reason` is optional here only so its absence is refused by name, never as a parse error.
 */
export const feedbackConfirmWaitRequestSchema = z.strictObject({
	until: z.iso.datetime({ offset: true }),
	on: z.enum(FEEDBACK_CONFIRM_WAIT_ON).optional(),
	reason: z.string().max(FEEDBACK_LIMITS.confirmWaitReason).optional(),
	/**
	 * With `on: room_message`, the chat group (`rid`) and thread (its first message's id) the message
	 * is awaited in (ISS-1038); absent, the thread the item was recorded from. Both or neither.
	 */
	rid: z.string().trim().min(1).max(200).optional(),
	thread: z.string().trim().min(1).max(200).optional(),
});
export type FeedbackConfirmWaitRequest = z.infer<
	typeof feedbackConfirmWaitRequestSchema
>;
export const FEEDBACK_CONFIRM_WAIT_SHAPE = `{ until: ISO 8601 date-time within ${FEEDBACK_LIMITS.confirmWaitDays} days, on?: ${FEEDBACK_CONFIRM_WAIT_ON.join(" | ")}, reason, rid? and thread? (with on: room_message, where the message is awaited; else the thread the item was recorded from) }`;

/** The room thread a wait on a room message is ended from (ISS-1038). */
export interface FeedbackConfirmWaitRoom {
	/** The chat group. */
	rid: string;
	/** The thread, by its first message's id. */
	thread: string;
}

/** A confirm wait still holding: until when, on what besides, why, and who set it when. */
export interface FeedbackConfirmWaitView {
	until: string;
	on: FeedbackConfirmWaitOn | null;
	/**
	 * With `on: room_message`, the one thread whose next member message ends it (ISS-1038). Null on a
	 * room-message wait set before Forge kept one, on an item no room thread is known for: only its date
	 * ends that wait.
	 */
	room: FeedbackConfirmWaitRoom | null;
	/** Null where the item's words are withheld from the viewer. */
	reason: string | null;
	setAt: string;
	setBy: string | null;
}

/**
 * The room message that ended a wait (ISS-1038): which message, in which room and thread, who wrote
 * it and when, and its words as the item's project keeps them (null where withheld from the viewer).
 */
export interface FeedbackConfirmWaitMetView extends FeedbackConfirmWaitRoom {
	message: string;
	author: string;
	at: string;
	text: string | null;
}

/** Who a message reaches: the item's own reporter, every reporter merged into it, or nobody (a note for members). */
export const FEEDBACK_MESSAGE_AUDIENCES = [
	"reporter",
	"all_reporters",
	"internal",
] as const;
export type FeedbackMessageAudience =
	(typeof FEEDBACK_MESSAGE_AUDIENCES)[number];

/**
 * `POST …/feedback/:fb/messages` sends; `…/messages/preview` answers what it would send, writing nothing.
 * `relayed` records what a person told reporters outside Forge (one no bell reaches, an agent, or a
 * person who turned the notice off): it is kept on the thread and sends no notice.
 */
export const feedbackMessageRequestSchema = z.strictObject({
	audience: z.enum(FEEDBACK_MESSAGE_AUDIENCES),
	text: z.string().max(FEEDBACK_LIMITS.message),
	relayed: z.boolean().optional(),
	writtenLang: writtenLangSchema.optional(),
});
export const FEEDBACK_MESSAGE_SHAPE = `{ audience: ${FEEDBACK_MESSAGE_AUDIENCES.join(" | ")}, text, relayed?: boolean, ${WRITTEN_LANG_SHAPE} }`;

export const feedbackEmptyRequestSchema = z.strictObject({});
export const FEEDBACK_EMPTY_SHAPE = "{}";

/** How long a clarification's question and what it needs back may be, which the form and core both hold. */
export const FEEDBACK_CLARIFICATION_LIMITS = {
	prompt: { min: 5, max: 2_000 },
	needed: { min: 3, max: 1_000 },
	recommended: { min: 2, max: 1_500 },
} as const;
const L = FEEDBACK_CLARIFICATION_LIMITS;
/**
 * `POST …/feedback/:fb/clarification`: an open question to the reporter (Q5), with the answer the asker
 * recommends, which the reporter sends by one click or writes over (REQ-66 BC-4).
 */
export const feedbackClarificationRequestSchema = z.strictObject({
	prompt: z
		.string()
		.trim()
		.min(L.prompt.min, {
			error: `the question is at least ${L.prompt.min} characters`,
		})
		.max(L.prompt.max, {
			error: `the question is at most ${L.prompt.max} characters`,
		}),
	needed: z
		.string()
		.trim()
		.min(L.needed.min, {
			error: `what is needed back is at least ${L.needed.min} characters`,
		})
		.max(L.needed.max, {
			error: `what is needed back is at most ${L.needed.max} characters`,
		}),
	recommended: z
		.string({
			error:
				"a clarification carries the answer you recommend, which the reporter can send by one click",
		})
		.trim()
		.min(L.recommended.min, {
			error: `the recommended answer is at least ${L.recommended.min} characters`,
		})
		.max(L.recommended.max, {
			error: `the recommended answer is at most ${L.recommended.max} characters`,
		}),
});
export const FEEDBACK_CLARIFICATION_SHAPE = "{ prompt, needed, recommended }";

/**
 * `POST …/feedback/similar`: the items most like a draft not yet filed, read the way an item's own
 * Similar is (`SimilarFeedbackResponse`), so a person sees likely duplicates before sending.
 */
export const similarFeedbackDraftSchema = z.strictObject({
	title: titleText(FEEDBACK_LIMITS.title),
	body: bodyText(FEEDBACK_LIMITS.body).optional(),
});
export type SimilarFeedbackDraft = z.infer<typeof similarFeedbackDraftSchema>;
export const SIMILAR_FEEDBACK_DRAFT_SHAPE = "{ title, body? }";

/** What an attachment may be marked as: `approved_design` is a mockup a person approved (ISS-879). */
export const FEEDBACK_ATTACHMENT_LABELS = ["approved_design"] as const;
export type FeedbackAttachmentLabel =
	(typeof FEEDBACK_ATTACHMENT_LABELS)[number];

/** `POST …/feedback/:fb/attachments`: bytes as base64, flagged on a sensitive project. */
export const feedbackAttachmentRequestSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	mime: z.string().trim().min(3).max(200),
	contentBase64: z.string().min(4),
	/** The attacher's word that nothing personal shows in it (REQ-66 BC-7); absent, it is not. */
	redacted: z.boolean().optional(),
	label: z.enum(FEEDBACK_ATTACHMENT_LABELS).optional(),
});
export type FeedbackAttachmentRequest = z.infer<
	typeof feedbackAttachmentRequestSchema
>;
export const FEEDBACK_ATTACHMENT_SHAPE = `{ name, mime, contentBase64, redacted?, label?: ${FEEDBACK_ATTACHMENT_LABELS.join(" | ")} }`;

/**
 * `DELETE …/feedback/:fb/attachments/:aid` (ISS-1327): one attachment and its bytes deleted, the
 * item's other attachments and text kept, and why written on the item's record as an internal note.
 */
export const feedbackAttachmentDeleteRequestSchema = z.strictObject({
	reason: z.string().max(FEEDBACK_LIMITS.reason),
});
export type FeedbackAttachmentDeleteRequest = z.infer<
	typeof feedbackAttachmentDeleteRequestSchema
>;
export const FEEDBACK_ATTACHMENT_DELETE_SHAPE = "{ reason }";

/** `GET /api/projects/:id/feedback` — `phase` is comma-separated. */
export const listFeedbackQuerySchema = z.strictObject({
	phase: z
		.string()
		.optional()
		.transform((s) => (s ? s.split(",") : undefined))
		.pipe(z.array(z.enum(FEEDBACK_PHASES)).optional()),
	q: z.string().max(200).optional(),
	requirement: z.string().trim().min(1).max(64).optional(),
});

export interface FeedbackTargetView {
	type: FeedbackTargetType;
	/** REQ-n, ISS-n, a release version, a workflow flow, `<provider>/<contract>@<version>`, a served
	 *  route, tool or command as `<contract>:<element>`, a mockup's MK-n, or the screen as written. */
	key: string;
	title: string | null;
	/** On a workflow target, the step or edge the item names; absent, it is about the whole workflow. */
	node?: NodeRef;
	/** The words the design gives each step `node` names, by step id; a step the design no longer has
	 *  is left out, and is read by its id. */
	stepNames?: Record<string, string>;
}

/** One route, tool or command a project serves, as `GET …/feedback/endpoints` lists it for the About picker. */
export interface FeedbackEndpointView {
	/** `<contract>:<element>`, the name a create or retarget may send as `endpoint`. */
	key: string;
	contract: string;
	version: string;
	type: FeedbackEndpointContractType;
	element: string;
}

export interface FeedbackEndpointsResponse {
	endpoints: FeedbackEndpointView[];
}

/** One thing carrying a route: ISS-n, REQ-n, a suggestion id or FB-n, with its own status in its own vocabulary. */
export interface FeedbackCarrierView {
	key: string | null;
	status: string | null;
	/** The version of the release an issue carrier is cut into; absent on any other carrier and until cut. */
	release?: string | null;
}

export interface FeedbackRouteView {
	route: FeedbackRoute;
	/** What carries it: every issue of an issue route, the one carrier of another, none for an answer. */
	carriers: FeedbackCarrierView[];
	answer: string | null;
}

export interface FeedbackDecisionView {
	id: string;
	decision: FeedbackDecision;
	route: FeedbackRoute | null;
	carrier: string | null;
	reason: string | null;
	/** Null on a decision Forge took itself, which has no person. */
	decidedBy: string | null;
	decidedByName: string | null;
	decidedAgency: "human" | "agent" | "system";
	decidedAt: string;
	fromSuggestionId: string | null;
	/** The person's reason on the accept of the suggestion that wrote this decision (ISS-281); null
	 *  when it came from no suggestion, the accept gave none, or the item's text is withheld. */
	acceptReason: string | null;
	/** On an answer: the id of the reopen or reply it answers, a decision of this same history. */
	inReplyTo: string | null;
	/** `reason` as said: a person's words carried as written, Forge's own by its key. */
	says: { reason: Said | null };
}

/** One person who reported the item, itself or by a duplicate merged into it (`from` names that duplicate). */
export interface FeedbackReporterView {
	id: string;
	name: string | null;
	agency: "human" | "agent";
	/** The duplicate this reporter filed, when they reported it by one; null for the item's own reporter. */
	from: string | null;
	/** The product whose server key filed it (ISS-922), the reporter being that product; null for a person or an agent. */
	product: string | null;
}

/** One report of the item after its filing: a repeat that joined it rather than becoming an item (REQ-66 BC-3). */
export interface FeedbackOccurrenceView {
	id: string;
	reporter: { id: string; name: string | null; agency: "human" | "agent" };
	/** What they said, scrubbed as the item's own text is; null on a report that said nothing new. */
	said: string | null;
	/** The screenshot taken with it, one of the item's attachments; null where none was kept. */
	attachmentId: string | null;
	/** The project it was reported from, where that is not the item's own. */
	from: { slug: string; name: string } | null;
	at: string;
}

/** What a reader sees of one message: a notice a reporter received, or an internal note members keep. */
export interface FeedbackMessageView {
	id: string;
	audience: FeedbackMessageAudience;
	text: string;
	/** The language `text` was written in; null where it was written before that was stored, or is withheld. */
	writtenLang: WrittenLang | null;
	sentBy: string;
	sentByName: string | null;
	sentAgency: "human" | "agent";
	sentAt: string;
	/** The reporters it was addressed to; empty for an internal note, which reaches no one, and for a relay. */
	recipients: { id: string; name: string | null }[];
	/** A person told the reporters outside Forge and recorded what they said; no bell carried it. */
	relayed: boolean;
}

/** The exact notice a send would deliver, as its reporters will read it, and who gets it. */
export interface FeedbackMessagePreview {
	audience: Exclude<FeedbackMessageAudience, "internal">;
	title: string;
	body: string;
	recipients: { id: string; name: string | null }[];
	/** Reporters who have no bell and so are not told by it: named, never skipped. */
	notReached: { id: string; name: string | null; why: string }[];
}

export interface FeedbackMessagePreviewResponse {
	preview: FeedbackMessagePreview;
}

/**
 * Where an item reported through the Forge door came from (REQ-47 BC-4): its first report's reporter
 * and the project, issue, run and client they were in, and how many times it was reported.
 */
export interface FeedbackOriginView {
	/** The filing and every later report of its signal key while it was open. */
	occurrences: number;
	project: { id: string; slug: string; name: string } | null;
	issue: { id: string; key: string } | null;
	run: string | null;
	clientVersion: string | null;
	reporter: { id: string; name: string | null; agency: "human" | "agent" };
	at: string;
}

export interface FeedbackAttachmentView {
	id: string;
	/** The reporter's word that nothing personal shows in it; on a project that redacts, only such bytes reach a model. */
	redacted: boolean;
	/** The duplicate this evidence was filed on, when it moved here with it; null on the item's own. */
	from: string | null;
	name: string;
	mime: string;
	size: number;
	/** What the attacher marked it as; null where they marked nothing. */
	label: FeedbackAttachmentLabel | null;
	/** On a sensitive project: may hold personal data, so it is never sent to a provider. */
	flagged: boolean;
	/** Who attached it, so a recording on the item names who made it (REQ-35 BC-8). */
	uploadedBy: string;
	uploadedByName: string | null;
	createdAt: string;
	/** Where its bytes are read: the item's own attachment route, under the item's key. */
	url: string;
}

/** Whose turn a row is: `you` is the viewer, `issue` a carrier (an issue, a requirement, a root
 *  item), `none` nothing is owed. */
export const FEEDBACK_WAITING_KINDS = [
	"you",
	"person",
	"agent",
	"issue",
	"none",
] as const satisfies readonly WaitingKind[];
export type FeedbackWaitingKind = (typeof FEEDBACK_WAITING_KINDS)[number];

/** One item as a list row reads it; the derived facts are the server's, never the client's. */
export interface FeedbackSummary
	extends Standing<FeedbackAttentionGroup, FeedbackWaitingKind> {
	/** Set on a shipped issue-routed item nothing told its reporter, by which of the two it is. */
	reporterNotTold: FeedbackNotTold | null;
	id: string;
	key: string;
	title: string;
	/** The language the title and body were written in; null where it was written before that was stored, or is withheld. */
	writtenLang: WrittenLang | null;
	kind: FeedbackKind;
	severity: FeedbackSeverity;
	status: FeedbackStatus;
	phase: FeedbackPhase;
	/** The one word the row's chip says (`FEEDBACK_ROW_CHIPS`), from its phase and group, never the client's. */
	chip: FeedbackRowChip;
	target: FeedbackTargetView;
	route: FeedbackRouteView | null;
	reporter: { id: string; name: string | null; agency: "human" | "agent" };
	/** Set on an item reported through the Forge door: where it came from; null on any other. */
	origin: FeedbackOriginView | null;
	dueAt: string | null;
	/** Since when its wait stands, when that falls due, and whether it is stuck and why (REQ-48 BC-8). */
	times: StandingTimes;
	/** Parked out of New until then, with the reason; null when not snoozed or the snooze ran out. */
	snoozed: { until: string; reason: string | null } | null;
	redacted: boolean;
	redactedAt: string | null;
	createdAt: string;
	updatedAt: string;
}

/**
 * How the reporter heard the work shipped: the release's own notice, a message to reporters, a relay a
 * person recorded, or, for a reporter that is an agent, its own read of the item, which asks it to
 * confirm or reopen once the work shipped.
 */
export const FEEDBACK_TOLD_HOWS = [
	"notice",
	"message",
	"relayed",
	"asked",
] as const;
export type FeedbackToldHow = (typeof FEEDBACK_TOLD_HOWS)[number];

/**
 * Whether the reporter was told the work shipped: how, when and for which release; or why nobody was
 * told, so a reporter Forge cannot reach is named, never skipped.
 */
export type FeedbackShipNotice =
	| {
			state: "told";
			how: FeedbackToldHow;
			at: string;
			release: string | null;
			/** Who sent the message or recorded the relay; null for the release's own notice. */
			by: string | null;
			/** When and in which release the work shipped, as the not-told reading names it. */
			shipped: { at: string | null; release: string | null };
			/** How a person told them, in English (`a message from Dana`); null for the release's own notice. */
			told: string | null;
			says: { told: Said | null };
	  }
	| {
			state: "not_told";
			reason: string;
			says: { reason: Said };
			/** What the record says about the ship itself: when, and in which release (null when no release carries it). */
			shipped: { at: string | null; release: string | null };
			/** The work shipped before this project's first release notice, so no release owed this reporter one; nobody owes a relay. */
			beforeNotices: boolean;
			/** This project's first release notice, the cutoff `beforeNotices` is read against; null while none was sent. */
			noticesBegan: string | null;
	  };

/** Why a shipped item's reporter was not told: a relay is owed, or it shipped before release notices existed. */
export type FeedbackNotTold = "owed" | "before_notices";

/** The confirmation of the fix: who and when, or that nobody did within the window and Forge did. */
export interface FeedbackVerifiedView {
	at: string;
	how: "person" | "automatic";
	/** Who confirmed it; null when Forge did after the window. */
	by: string | null;
	byName: string | null;
	/** The reporter, when they are the one who confirmed it. */
	byReporter: boolean;
	reason: string | null;
	says: { reason: Said | null };
}

/** One question about a feedback item: a clarification asked of its reporter, or the steward's question about it. */
export interface FeedbackQuestionView {
	id: string;
	kind: "clarification" | "steward";
	status: string;
	/** What it asked and what came back; null where the item's words are withheld from the viewer. */
	prompt: string | null;
	answer: string | null;
	askedAt: string;
	answeredAt: string | null;
}

/** What the record shows of a shipped fix, read from the violated criterion's coverage (`loop-close.ts`). */
export interface FeedbackShipEvidence {
	/** The criterion its triage named it violates, as REQ-n BC-m; null where it named none. */
	criterion: string | null;
	/** That criterion's verdict on the running build; null where none counts or no criterion is named. */
	verdict:
		| "passing"
		| "failing"
		| "stale"
		| "not_live"
		| "not_judged"
		| "gap"
		| null;
	/** Why it reads as it does, in one sentence; null where a verdict counts. */
	why: string | null;
	/** The clip or picture the counting verdict cites, served at `url`; null where it cites none. */
	clip: { name: string; mime: string; url: string } | null;
	/** What the reporter is shown, in one English sentence; `says.reads` is the same, said. */
	reads: string;
	says: { reads: Said };
}

export interface FeedbackView extends FeedbackSummary {
	/** Set once the item is verified. */
	verified: FeedbackVerifiedView | null;
	/** While a shipped agent-reported item's confirm waits (ISS-902): why, and until when; null when none holds. */
	confirmWait: FeedbackConfirmWaitView | null;
	/** The room message that ended its wait (ISS-1038), until the wait is set again or the item settles; else null. */
	confirmWaitMet: FeedbackConfirmWaitMetView | null;
	/**
	 * While it reads resolved and names a violated criterion: when the record is read on "is the
	 * problem gone?" if nobody has answered, and the window that dates it. Null where no criterion is
	 * named, since then no record can say. Either way a person answers; nothing verifies it by itself.
	 */
	recordCheck: { at: string; windowDays: number } | null;
	/** Past its window, what the record reads, as the sweep wrote it: the item waits on a holder of feedback.approve. */
	verifyHeld: { at: string; why: string } | null;
	/** Null until the work that carries the item has shipped (phase resolved or verified on an issue route). */
	shipNotice: FeedbackShipNotice | null;
	body: string | null;
	whereSeen: string | null;
	duplicateOf: string | null;
	duplicates: string[];
	decisions: FeedbackDecisionView[];
	attachments: FeedbackAttachmentView[];
	/** Everyone who reported it: its own reporter first, then those of its occurrences and of the duplicates merged into it. */
	reporters: FeedbackReporterView[];
	/** Every later report that joined it, oldest first. */
	occurrences: FeedbackOccurrenceView[];
	/** Messages sent to reporters, and the internal notes the viewer may read, oldest first. */
	messages: FeedbackMessageView[];
	/** The clarification the reporter is shown: the oldest still open, else the latest asked (REQ-66 BC-4). */
	clarification: {
		id: string;
		status: string;
		/** The round an answer names (`POST /api/questions/:id/answer`). */
		round: number;
		prompt: string | null;
		/** The answer the asker recommends; null on a question asked before one was required, or withheld. */
		recommended: string | null;
		answer: string | null;
	} | null;
	/**
	 * Once the work shipped (resolved or verified on an issue route): what the reporter is shown when
	 * asked to confirm, the violated criterion's verdict on the running build and its clip. Null before.
	 */
	shipEvidence: FeedbackShipEvidence | null;
	/** Every question about the item, open and answered, newest first: read here, never on a page of its own (REQ-33 BC-8). */
	questions: FeedbackQuestionView[];
	/** Proposed triage suggestions waiting on a person. */
	openSuggestions: number;
	/** What the viewer may do now; a refusal still names why when they try anyway. */
	can: {
		triage: boolean;
		/** Drop it with a reason: an item that reads planned, which a route can no longer be picked for. */
		drop: boolean;
		verify: boolean;
		reopen: boolean;
		askVerify: boolean;
		redact: boolean;
		/** Correct what the item is about, at any phase; never on an item core filed about a contract version. */
		retarget: boolean;
		snooze: boolean;
		/** Send a message to its reporters. */
		message: boolean;
		/** Tell its reporters now that the work shipped: a shipped item nothing told yet, with a reporter a bell reaches. */
		tellShipped: boolean;
		/** Write an internal note, which no reporter is ever sent. */
		note: boolean;
		/** Add an attachment: a project writer, while the reporter's data stands. */
		attach: boolean;
		/** Ask the reporter a clarification: a project writer, before it is routed (REQ-66 BC-4). */
		clarify: boolean;
		/** Answer the shown clarification: its reporter, a project writer, while it is open. */
		answerClarification: boolean;
	};
	sensitive: boolean;
}

export interface FeedbackResponse {
	feedback: FeedbackView;
	repeat?: boolean;
	duplicateCheck?: FeedbackDedup;
}

/** `POST …/feedback/:fb/attachments`: the item as it reads next, and the id of the file just attached. */
export interface FeedbackAttachResponse extends FeedbackResponse {
	attachmentId: string;
}

export interface FeedbackListResponse {
	feedback: FeedbackSummary[];
	/** The reports by whose turn it is, one per root: a duplicate is its original's occurrence (REQ-66 BC-3). */
	counts: Record<FeedbackAttentionGroup, number>;
	/** How many reports `counts` holds, and how many of them are neither done nor dropped. */
	total: number;
	open: number;
	/** Shipped items whose reporter nothing told, counted apart: owed a relay, or shipped before release notices existed (since `noticesBegan`). */
	untold: { owed: number; beforeNotices: number; noticesBegan: string | null };
	sensitive: boolean;
}

export interface SimilarFeedbackResponse {
	/** `ok`, no vector row yet (`not_embedded`), or the item's own embedding status, never collapsed. */
	status:
		| "ok"
		| "not_embedded"
		| "provider_not_configured"
		| "failed"
		| "withheld_by_policy";
	message?: string;
	model?: string;
	hits: {
		key: string;
		title: string;
		phase: FeedbackPhase;
		similarity: number;
		/** The root this hit is a duplicate of, by key, the item a duplicate route names; null where the hit is itself a root (ISS-1402). */
		duplicateOf: string | null;
		/** The issues carrying the root's issue route, by key, oldest first; empty where no issue does (ISS-1402). */
		carriers: string[];
	}[];
}

/** What a triage accept wrote, read back for the caller. */
export interface FeedbackTriageEffect {
	feedback: string;
	route: FeedbackTriageRoute;
	/** What carries the route by key, every issue of an issue route; none for a decline or an answer. */
	carriers: string[];
	/** What the act did that the triager should not miss: an issue it filed with no criteria (ISS-1426). */
	warnings?: FeedbackTriageWarning[];
}

/** An issue the triage filed with no typed criteria, and the door that adds them. */
export interface FeedbackTriageWarning {
	code: "ISSUE_FILED_WITHOUT_CRITERIA";
	path: string;
	detail: string;
}

/** A feedback item's key, `FB-<seq>`. */
export const feedbackKey = (seq: number) => `FB-${seq}`;
