// one declaration of the suggestion vocabulary (workflow suggestion-lifecycle rev 9, ISS-58):
// core's table CHECKs, REST, MCP and the web all import these values, the request schemas and the
// response shapes from here, so no surface can name a kind, status or code another does not know.

import { z } from "zod";
import {
	CONTRACT_WAIT_TARGET_REFUSAL_CODES,
	contractWaitTargetSchema,
} from "./contract-waits.js";
import { criterionTitleSchema } from "./criterion-title.js";
import {
	type FeedbackTriageEffect,
	feedbackDedupSchema,
	feedbackTriageSchema,
} from "./feedback.js";
import type { IssueStatusTone } from "./issue-vocabulary.js";
import { PERMISSION_REFUSAL_CODES } from "./permissions.js";
import {
	REGISTRY_ISSUE_COMPLEXITIES,
	REGISTRY_ISSUE_PRIORITIES,
} from "./pipeline-registry.js";
import { ANSWER_VIEWS, pickFields } from "./projection.js";
import { REASON_TEXT_MAX } from "./reason-text.js";
import type { ProblemBody, RefusalStatuses } from "./refusal.js";
import {
	draftPictureSchema,
	revisionKindField,
} from "./requirement-pictures.js";
import {
	designChangePayloadSchema,
	WORKFLOW_STEP_ID,
} from "./workflow-health.js";

/** Every kind a stored row may hold: the six kinds rev 2 names, feedback_triage (workflow feedback-triage, ISS-59) and design_change (workflow step-health, REQ-17 BC-12); cluster, stale_requirement, conflict, verify and ask_reporter are deferred. A retired kind stays here so its rows remain history. */
export const SUGGESTION_KINDS = [
	"requirement_draft",
	"revision_diff",
	"readiness",
	"breakdown",
	"triage",
	"duplicate",
	"feedback_triage",
	"design_change",
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

/**
 * Kinds no door proposes or accepts any more, refused SUGGESTION_KIND_RETIRED. `readiness`: the
 * requirement's ready checklist decides readiness (REQ-34 BC-3; requirement-to-delivery r19, step
 * `ready`, which replaces the readiness suggestion and its gate).
 */
export const RETIRED_SUGGESTION_KINDS = [
	"readiness",
] as const satisfies readonly SuggestionKind[];
export type RetiredSuggestionKind = (typeof RETIRED_SUGGESTION_KINDS)[number];
export type ProposableSuggestionKind = Exclude<
	SuggestionKind,
	RetiredSuggestionKind
>;
export const isRetiredSuggestionKind = (
	kind: string,
): kind is RetiredSuggestionKind =>
	(RETIRED_SUGGESTION_KINDS as readonly string[]).includes(kind);
/** The kinds a producer may propose: every stored kind but the retired ones. */
export const PROPOSABLE_SUGGESTION_KINDS = SUGGESTION_KINDS.filter(
	(k): k is ProposableSuggestionKind => !isRetiredSuggestionKind(k),
) as readonly ProposableSuggestionKind[] as [
	ProposableSuggestionKind,
	...ProposableSuggestionKind[],
];

/** proposed → accepted | rejected | stale | withdrawn (rev 3; only the producer withdraws). */
export const SUGGESTION_STATUSES = [
	"proposed",
	"accepted",
	"rejected",
	"stale",
	"withdrawn",
] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

/** How a person reads a suggestion's status: a proposal waits on a person; the rest are settled. */
export const SUGGESTION_STATUS_LABELS: Record<SuggestionStatus, string> = {
	proposed: "Awaiting a decision",
	accepted: "Accepted",
	rejected: "Rejected",
	stale: "Stale",
	withdrawn: "Withdrawn",
};

export const SUGGESTION_STATUS_TONES: Record<
	SuggestionStatus,
	IssueStatusTone
> = {
	proposed: "you",
	accepted: "ready",
	rejected: "done",
	stale: "done",
	withdrawn: "done",
};

export const SUGGESTION_STATUS_GLYPHS: Record<SuggestionStatus, string> = {
	proposed: "●",
	accepted: "✓",
	rejected: "×",
	stale: "↻",
	withdrawn: "–",
};

/** Who wrote it: the BA assistant door, an agent credential, or a person through REST. */
export const SUGGESTION_PRODUCERS = [
	"ba_assistant",
	"agent",
	"person",
] as const;
export type SuggestionProducer = (typeof SUGGESTION_PRODUCERS)[number];

/** What a suggestion is about: one arm of its exclusive arc. */
export const SUGGESTION_TARGET_TYPES = [
	"requirement",
	"issue",
	"feedback",
	"workflow",
] as const;
export type SuggestionTargetType = (typeof SUGGESTION_TARGET_TYPES)[number];

/** An item embedding row's state: a write never skips in silence (Q7), a no_egress project's included (Q8). */
export const ITEM_EMBEDDING_STATUSES = [
	"embedded",
	"provider_not_configured",
	"failed",
	"withheld_by_policy",
] as const;
export type ItemEmbeddingStatus = (typeof ITEM_EMBEDDING_STATUSES)[number];

/** At most this many proposed suggestions wait on one target (SUGGESTION_QUEUE_FULL). */
export const SUGGESTION_MAX_OPEN_PER_TARGET = 5;
/** A suggestion nobody decided within this many days is marked stale by the retention sweep. */
export const SUGGESTION_STALE_AFTER_DAYS = 30;
/** A rejected, stale or withdrawn suggestion keeps its payload this many days after the decision. */
export const SUGGESTION_PURGE_PAYLOAD_AFTER_DAYS = 90;

/** Every refusal a suggestion write or the BA door answers with, by name. */
const SUGGESTION_REFUSAL_CODES = [
	"SUGGESTION_PAYLOAD_INVALID",
	"SUGGESTION_TARGET_INVALID",
	"SUGGESTION_KIND_RETIRED",
	"SUGGESTION_BASE_STALE",
	"SUGGESTION_BASE_REQUIRED",
	"SUGGESTION_DUPLICATE",
	"SUGGESTION_REJECTED_BEFORE",
	"SUGGESTION_QUEUE_FULL",
	...PERMISSION_REFUSAL_CODES,
	"SUGGESTION_REJECT_REASON_REQUIRED",
	"SUGGESTION_DECIDED",
	"SUGGESTION_WITHDRAW_FORBIDDEN",
	"SUGGESTION_BLOCKER_UNKNOWN",
	"SUGGESTION_BLOCKER_TERMINAL",
	"SUGGESTION_BUILD_UNNAMED",
	"SUGGESTION_BUILD_UNPINNED",
	"SUGGESTION_BUILD_STEPS_UNBUILT",
	"SUGGESTION_REVISION_UNCHANGED",
	"SUGGESTION_BREAKDOWN_OPEN",
	"WORKFLOW_NODE_UNKNOWN",
	"WORKFLOW_NODE_AMBIGUOUS",
	"SUGGESTION_DESIGN_UNKNOWN",
	"SUGGESTION_DESIGN_NOT_APPROVED",
	"SUGGESTION_JOURNEY_SUGGESTED",
	"SUGGESTION_REFUSED",
	"SUGGESTION_SUPERSEDES_UNKNOWN",
	...CONTRACT_WAIT_TARGET_REFUSAL_CODES,
] as const;
export type SuggestionRefusalCode = (typeof SUGGESTION_REFUSAL_CODES)[number];
export const SUGGESTION_REFUSAL_STATUSES = {
	SUGGESTION_BASE_STALE: 409,
} as const satisfies RefusalStatuses<SuggestionRefusalCode>;

export interface SuggestionRefusal {
	code: SuggestionRefusalCode;
	path: string;
	detail: string;
}

/** A requirement revision's spec, as ISS-57's revision write takes it. */
/**
 * A business question the revision leaves open: who answers it, and whether the agree waits for it
 * (a blocking one still open is a gap in its ready checklist). Written without `questionId`, core asks it as a question on the
 * requirement and stores the id; a later revision carries the id to keep the same question.
 */
export const requirementOpenQuestionSchema = z.strictObject({
	question: z.string().trim().min(5).max(2_000),
	whoAnswers: z.string().trim().min(1).max(200),
	blocking: z.boolean(),
	questionId: z.uuid().optional(),
});

/**
 * Something the revision takes as true without proof: whose it is, how it will be confirmed, and
 * the record it was taken from (REQ-34 BC-13). The intake assistant names a source on every one it
 * fills; a person's own assumption may name none.
 */
export const requirementAssumptionSchema = z.strictObject({
	text: z.string().trim().min(5).max(2_000),
	owner: z.string().trim().min(1).max(200),
	confirmBy: z.string().trim().min(3).max(1_000),
	source: z.string().trim().min(1).max(200).optional(),
	// the answer the assistant filled and the value it assumed there, so a later edit reads it corrected
	field: z.string().trim().min(1).max(40).optional(),
	value: z.string().max(2_000).optional(),
	// derived on every read (`requirements/assumption-corrections.ts:withCorrections`), so a spec read
	// back is writable as it stands; a write never stores it (`requirements/revision-write.ts:specOf`)
	corrected: z.boolean().optional(),
});

/**
 * What bounds a spec's open questions: the list as JSON, in bytes. A bound on the payload, never on
 * how many questions a requirement leaves open (ISS-904): it carries every one its input leaves unsettled.
 */
export const REQUIREMENT_OPEN_QUESTIONS_MAX_BYTES = 256 * 1024;

export const requirementSpecSchema = z.strictObject({
	goal: z.string().max(20_000).optional(),
	personas: z.array(z.string().max(500)).max(50).optional(),
	scopeIn: z.array(z.string().max(2_000)).max(100).optional(),
	scopeOut: z.array(z.string().max(2_000)).max(100).optional(),
	openQuestions: z
		.array(requirementOpenQuestionSchema)
		.refine(
			(list) =>
				new TextEncoder().encode(JSON.stringify(list)).length <=
				REQUIREMENT_OPEN_QUESTIONS_MAX_BYTES,
			`the open questions are at most ${REQUIREMENT_OPEN_QUESTIONS_MAX_BYTES} bytes of JSON`,
		)
		.optional(),
	assumptions: z.array(requirementAssumptionSchema).max(50).optional(),
});

export const REQUIREMENT_CRITERION_FORMS = ["statement", "scenario"] as const;

/** One criterion of a revision: a live BC code keeps it, no code takes the next one. */
export const requirementCriterionSchema = z.strictObject({
	code: z
		.string()
		.regex(/^BC-[1-9][0-9]*$/, "a criterion code reads BC-n")
		.optional(),
	body: z.string().trim().min(1).max(10_000),
	form: z.enum(REQUIREMENT_CRITERION_FORMS).optional(),
	/** A short title its row shows, at most eight words (refused by name over that); `null` clears it, left out keeps it. */
	title: criterionTitleSchema,
});

/** A revision as a suggestion proposes it: the draft's kind and its picture ride with it (REQ-35 BC-10). */
const revisionWrite = {
	reason: z.string().trim().min(1).max(REASON_TEXT_MAX),
	/** Left out, a revision carries the head's spec (an edit of the open draft keeps the draft's); `{}` clears it. */
	spec: requirementSpecSchema.optional(),
	tldr: z.string().max(4_000).nullable().optional(),
	changeSummary: z.string().max(4_000).nullable().optional(),
	criteria: z.array(requirementCriterionSchema).max(200),
	kind: revisionKindField,
	picture: draftPictureSchema.optional(),
};

const bcCode = z.string().regex(/^BC-[1-9][0-9]*$/);

/** A breakdown issue's blocker: a number is the index of another issue in the same payload; a
 *  string names an existing live issue of the project by key (ISS-12) or uuid, so the order can
 *  run after another requirement's work (ISS-89). */
const breakdownBlocker = z.union([
	z.number().int().min(0),
	z.string().trim().min(1).max(200),
]);

/** What a breakdown issue is filed with when its item leaves the field out (decision on design
 *  suggestion-lifecycle, ISS-117); complexity has no default, since an empty one picks the heaviest rung. */
export const BREAKDOWN_ISSUE_DEFAULTS = {
	priority: "medium",
	category: "feature",
} as const;

/** Each kind's payload and the targets it may name; a payload that does not parse is refused. */
export const SUGGESTION_PAYLOADS = {
	requirement_draft: {
		targets: ["issue", "workflow"],
		schema: z.strictObject({
			title: z.string().trim().min(1).max(500),
			...revisionWrite,
			/** On a workflow target (a first requirement, project-onboarding `requirements`): the
			 *  other approved designs it serves beside the journey it targets. */
			designs: z.array(z.uuid()).max(20).optional(),
		}),
	},
	revision_diff: {
		targets: ["requirement"],
		schema: z.strictObject(revisionWrite),
	},
	// retired (RETIRED_SUGGESTION_KINDS): no target takes it and no payload parses for it
	readiness: {
		targets: [],
		schema: z.never(),
	},
	breakdown: {
		targets: ["requirement"],
		schema: z.strictObject({
			issues: z
				.array(
					z.strictObject({
						title: z.string().trim().min(1).max(500),
						description: z.string().max(20_000).optional(),
						criteria: z
							.array(
								z.strictObject({
									body: z.string().trim().min(1).max(4_000),
									tracesTo: bcCode,
								}),
							)
							.min(1)
							.max(100),
						blockedBy: z.array(breakdownBlocker).max(50).optional(),
						complexity: z.enum(REGISTRY_ISSUE_COMPLEXITIES),
						priority: z.enum(REGISTRY_ISSUE_PRIORITIES).optional(),
						category: z.string().trim().min(1).max(100).optional(),
						builds: z.string().trim().min(1).max(200).nullable().optional(),
						/** The steps of the design it builds that the issue builds, named on its build link. */
						steps: z
							.array(z.string().regex(WORKFLOW_STEP_ID))
							.min(1)
							.max(40)
							.optional(),
						/** The provider versions the issue builds against that are not approved yet: each is written
						 *  as its wait (contract >= minVersion) in the accept's own transaction. */
						contractWaits: z
							.array(contractWaitTargetSchema)
							.min(1)
							.max(20)
							.optional(),
						/** The observed steps (nodes of the design's latest observation) the issue removes or rebuilds. */
						observedSteps: z
							.array(z.string().regex(WORKFLOW_STEP_ID))
							.min(1)
							.max(40)
							.optional(),
					}),
				)
				.min(1)
				.max(30),
			uncovered: z
				.array(z.strictObject({ code: bcCode, reason: z.string() }))
				.max(100)
				.optional(),
		}),
	},
	triage: {
		targets: ["issue"],
		schema: z.strictObject({
			priority: z.enum(["low", "medium", "high", "critical"]).optional(),
			category: z.string().max(100).optional(),
			complexity: z.enum(REGISTRY_ISSUE_COMPLEXITIES).optional(),
			route: z.string().max(200).optional(),
			note: z.string().trim().min(1).max(REASON_TEXT_MAX),
		}),
	},
	feedback_triage: {
		targets: ["feedback"],
		schema: feedbackTriageSchema.extend({
			dedup: feedbackDedupSchema.optional(),
		}),
	},
	design_change: {
		targets: ["workflow"],
		schema: designChangePayloadSchema,
	},
	duplicate: {
		targets: ["requirement", "issue"],
		schema: z.strictObject({
			duplicateOf: z.string().trim().min(1).max(200),
			similarity: z.number().min(0).max(1).optional(),
			note: z.string().max(REASON_TEXT_MAX).optional(),
		}),
	},
} as const satisfies Record<
	SuggestionKind,
	{ targets: readonly SuggestionTargetType[]; schema: z.ZodType }
>;

const targetFields = {
	requirement: z.string().trim().min(1).max(64).optional(),
	issue: z.string().trim().min(1).max(200).optional(),
	feedback: z.string().trim().min(1).max(64).optional(),
	workflow: z.string().trim().min(1).max(200).optional(),
};

/** What `baseRevision` holds, said the same in the shape, the schema and the stale refusal (REQ-8 BC-1). */
const BASE_REVISION_MEANING =
	"the target's revision you read (a revision_diff on a requirement with an open revision takes that open one), or null where there is none: an issue, a feedback item, a requirement with no current revision";
const BASE_REVISION_BELOW_ONE =
	"a revision is 1 or more; a target that holds no revision takes baseRevision: null";

/** `POST /api/projects/:id/suggestions` — one of `requirement`, `issue`, `feedback` or `workflow`. */
export const createSuggestionRequestSchema = z.strictObject({
	// every stored kind, so a retired one reaches core and is refused SUGGESTION_KIND_RETIRED by name
	kind: z.enum(SUGGESTION_KINDS),
	...targetFields,
	baseRevision: z
		.number()
		.int()
		.min(1, BASE_REVISION_BELOW_ONE)
		.nullable()
		.describe(BASE_REVISION_MEANING),
	payload: z.unknown(),
	model: z.string().max(200).nullable().optional(),
	/** Why it is proposed, kept on the suggestion and never copied into what its accept writes: a
	 *  re-proposal answers the rejection it follows here, not in a slice's description (FB-139). */
	rationale: z.string().trim().min(1).max(REASON_TEXT_MAX).optional(),
	/** The earlier suggestion of this project this one answers or replaces, by id. */
	supersedes: z.uuid().optional(),
});
export const CREATE_SUGGESTION_SHAPE = `{ kind: ${PROPOSABLE_SUGGESTION_KINDS.join(" | ")}, requirement | issue | feedback | workflow, baseRevision: number | null, payload, model?, rationale?, supersedes? } — baseRevision is ${BASE_REVISION_MEANING}; rationale (at most ${REASON_TEXT_MAX} characters) and supersedes (an earlier suggestion's id in this project) stay on the suggestion and are never copied into what its accept writes`;

/** `POST /api/projects/:id/suggestions/:sid/accept` — the person's reason, kept on the row. */
export const acceptSuggestionRequestSchema = z.strictObject({
	reason: z.string().max(REASON_TEXT_MAX).nullable().optional(),
});
export const ACCEPT_SUGGESTION_SHAPE =
	"{ reason? } — why it is accepted, and on whose authority";

/** `POST /api/projects/:id/suggestions/:sid/revise` — a reviewer's edit: the original is rejected
 *  with `reason` and a new suggestion carrying `payload` is proposed by the reviewer (ISS-117). Its
 *  producer's own edit proposes the new one the same way and withdraws the original; `reason` may be
 *  empty there, since nothing is rejected. */
export const reviseSuggestionRequestSchema = z.strictObject({
	payload: z.unknown(),
	reason: z.string().max(REASON_TEXT_MAX),
});
export const REVISE_SUGGESTION_SHAPE =
	"{ payload, reason } — the whole payload as it should read, and why the original is changed (a reviewer must say why)";

/** `POST /api/projects/:id/suggestions/:sid/reject`. */
export const rejectSuggestionRequestSchema = z.strictObject({
	reason: z.string().max(REASON_TEXT_MAX),
});

/** `GET /api/projects/:id/suggestions` — `status` is comma-separated. */
export const listSuggestionsQuerySchema = z.strictObject({
	...targetFields,
	status: z
		.string()
		.optional()
		.transform((s) => (s ? s.split(",") : undefined))
		.pipe(z.array(z.enum(SUGGESTION_STATUSES)).optional()),
	view: z.enum(ANSWER_VIEWS).optional(),
});

/** One suggestion as every reader sees it. */
export interface SuggestionView {
	id: string;
	kind: SuggestionKind;
	status: SuggestionStatus;
	target: { type: SuggestionTargetType; id: string };
	baseRevision: number | null;
	/** null once purged, 90 days after a rejection, stale mark or withdrawal. */
	payload: unknown;
	payloadVersion: number;
	fingerprint: string;
	/** The suggestion this one revises: a reviewer's edit names the original it replaced. */
	revises: string | null;
	/** Why its producer proposed it; null when none was given, and once the payload is purged. */
	rationale: string | null;
	/** The earlier suggestion of the project its producer said this one supersedes. */
	supersedes: string | null;
	producerKind: SuggestionProducer;
	producerId: string | null;
	conversationMessageId: string | null;
	model: string | null;
	decidedBy: string | null;
	decidedAt: string | null;
	reason: string | null;
	createdAt: string;
	payloadPurgedAt: string | null;
	/** The list's reading of a proposed breakdown on a requirement (ISS-278); absent on every other
	 *  kind and status, and on a write's answer. */
	breakdown?: SuggestionBreakdownRead;
}

/** What one slice of a proposed breakdown waits on, as its accept would write the blocks edge: another
 *  slice of the same breakdown by index, an existing issue, or the refusal the accept would give. */
export type SuggestionBreakdownBlocker =
	| { slice: number; title: string }
	| { issue: string; title: string; status: string }
	| { ref: string; code: string; refusal: string };

/** One slice of a proposed breakdown, read from its stored payload at the requirement's head. */
export interface SuggestionBreakdownSlice {
	title: string;
	description: string | null;
	complexity: string;
	criteria: { code: string; body: string }[];
	/** The pinned design it builds and the revision the latest baseline pins it at; null when it
	 *  builds none, or where `buildsRefusal` says why the accept would refuse it. */
	builds: { flow: string; designRevision: number | null } | null;
	buildsRefusal: string | null;
	blockedBy: SuggestionBreakdownBlocker[];
}

/** A proposed breakdown as its accept would file it at the requirement's `revision`; a stored payload
 *  that no longer parses carries no slices and says why in `unreadable`. */
export interface SuggestionBreakdownRead {
	revision: number | null;
	slices: SuggestionBreakdownSlice[];
	uncovered: { code: string; reason: string }[];
	unreadable: string | null;
}

/** A revision_diff or requirement_draft accept: the revision it wrote, proposed for a revision_diff
 *  (the accept is its propose) and a draft for a first requirement. */
export interface SuggestionRevisionEffect {
	requirementId: string;
	requirement: string;
	revision: number;
	state: "draft" | "proposed";
	/** A first requirement's accept: the approved designs the new requirement was linked to. */
	designs?: string[];
}

/** One issue a breakdown accept filed: the fields written, the pinned design it builds, and which
 *  fields its item left out and took the default for. */
export interface SuggestionBreakdownIssue {
	issueId: string;
	key: string;
	priority: string;
	category: string;
	complexity: string;
	builds: string | null;
	defaulted: (keyof typeof BREAKDOWN_ISSUE_DEFAULTS)[];
	/** The waits its item named, as written: settled already where an approved version reaches it. */
	contractWaits: {
		waitId: string;
		contract: string;
		minVersion: string;
		dueAt: string | null;
		settledVersion: string | null;
	}[];
	/**
	 * Where the issue stands once admitted by its issue-ready checklist (Requirement lifecycle r15
	 * breakdown_check): `open`, or `draft` with each refusal that held it, in plain words. Absent on
	 * an effect read back from before admission ran at accept.
	 */
	admission?: {
		status: "open" | "draft";
		refusals: { code: string; path: string; detail: string }[];
	};
}

/** A breakdown accept: the issues it filed against the requirement at `revision`, each admitted or held at draft. */
export interface SuggestionBreakdownEffect {
	requirementId: string;
	requirement: string;
	revision: number;
	issues: SuggestionBreakdownIssue[];
}

export interface SuggestionIssueTriageEffect {
	issueId: string;
	issue: string;
	priority: string | null;
	category: string | null;
	complexity: string | null;
	routeCommentId: string | null;
}

/** A duplicate accept on an issue: dropped as a duplicate of its root, with a relates edge to it. */
export interface SuggestionDuplicateEffect {
	issueId: string;
	issue: string;
	duplicateOf: string;
	status: "dropped";
}

/** A duplicate accept on a requirement: dropped as a duplicate of the requirement it repeats. */
export interface SuggestionRequirementDuplicateEffect {
	requirementId: string;
	requirement: string;
	duplicateOf: string;
	status: "dropped";
}

/** What an accept wrote, read back for the caller; never stored on the row. */
export type SuggestionEffect =
	| SuggestionRevisionEffect
	| SuggestionBreakdownEffect
	| SuggestionIssueTriageEffect
	| SuggestionDuplicateEffect
	| SuggestionRequirementDuplicateEffect;

/** The answer to create, accept, reject, revise and withdraw. */
export interface SuggestionResponse {
	suggestion: SuggestionView;
	effect?: SuggestionEffect | FeedbackTriageEffect;
	/** A revise whose accept in the same act was refused: the revision stands at `proposed`, and
	 *  this names why it was not accepted, as a refusal's `error` reads. */
	acceptRefused?: ProblemBody["error"];
	/** What the write stored that its accept would refuse, said now rather than only at the accept:
	 *  a feedback triage whose `reproduced` answer names no attempt (ISS-2096 c35, FB-1808). */
	warnings?: SuggestionWarning[];
}

/** A refusal the accept would make, named when the suggestion is written; the write still stands. */
export interface SuggestionWarning {
	code: string;
	path: string;
	detail: string;
}

/** The answer to the list: the rows asked for, and how many are open on the target. */
export interface SuggestionListResponse {
	suggestions: SuggestionView[];
	open: number;
}

const SUGGESTION_SUMMARY_FIELDS = [
	"id",
	"kind",
	"status",
	"target",
	"baseRevision",
	"revises",
	"supersedes",
	"producerKind",
	"producerId",
	"model",
	"decidedBy",
	"decidedAt",
	"createdAt",
	"payloadPurgedAt",
] as const;

type SuggestionSummaryView = Pick<
	SuggestionView,
	(typeof SUGGESTION_SUMMARY_FIELDS)[number]
>;

export const suggestionSummaryOf = (
	view: SuggestionView,
): SuggestionSummaryView => pickFields(view, SUGGESTION_SUMMARY_FIELDS);
