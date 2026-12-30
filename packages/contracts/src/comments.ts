// one declaration of what a comment may sit on and what a decision must carry (ISS-83): core's
// CHECKs, REST, MCP and the web read these values, so no surface can name a scope another does not know

import { z } from "zod";
import { PERMISSION_REFUSAL_CODES } from "./permissions.js";
import { REASON_TEXT_MAX } from "./reason-text.js";
import { COMMENT_INTENTS, type CommentIntent } from "./record-events.js";
import { NODE_DECISION_SHAPE, nodeDecisionSchema } from "./workflow-health.js";
import {
	WRITTEN_LANG_SHAPE,
	type WrittenLang,
	writtenLangSchema,
} from "./written-lang.js";

export const COMMENT_SCOPES = [
	"issue",
	"requirement",
	"workflow",
	"feedback",
] as const;

export type CommentScope = (typeof COMMENT_SCOPES)[number];

export const ENTITY_COMMENT_SCOPES = [
	"requirement",
	"workflow",
	"feedback",
] as const;

export type EntityCommentScope = (typeof ENTITY_COMMENT_SCOPES)[number];

export const COMMENT_EVENT_KINDS = ["posted", "edited"] as const;
export const COMMENT_REFUSAL_CODES = [
	"COMMENT_REFUSED",
	"COMMENT_INTENT_UNKNOWN",
	/** An intent correction naming the intent the comment already has (ISS-585). */
	"COMMENT_INTENT_UNCHANGED",
	"COMMENT_SCOPE_INVALID",
	"COMMENT_DECISION_REQUIRED",
	"COMMENT_DECISION_INTENT_MISMATCH",
	"COMMENT_BODY_REQUIRED",
	"COMMENT_BODY_INVALID",
	"COMMENT_PARENT_MISMATCH",
	"COMMENT_DEPTH_EXCEEDED",
	...PERMISSION_REFUSAL_CODES,
	"COMMENT_RECORD_KEPT",
	/** A comment others replied to is kept, so no reply is left answering nothing. */
	"COMMENT_HAS_REPLIES",
	"COMMENT_DECISION_NODE_SCOPE",
	"WORKFLOW_NODE_UNKNOWN",
	"WORKFLOW_NODE_AMBIGUOUS",
] as const;

export type CommentRefusalCode = (typeof COMMENT_REFUSAL_CODES)[number];

export interface CommentRefusal {
	code: CommentRefusalCode;
	path: string;
	detail: string;
}

/** The most characters a comment body takes: the door, its card and the forge CLI say this one number. */
export const COMMENT_BODY_MAX = 64_000;

export {
	REASON_LINE_MAX,
	REASON_NOTE_MAX,
	REASON_PARAGRAPH_MAX,
	REASON_SENTENCE_MAX,
	REASON_TEXT_MAX,
} from "./reason-text.js";

const text = (max: number) => z.string().trim().min(1).max(max);

export const decisionFieldsSchema = z.strictObject({
	decision: text(REASON_TEXT_MAX),
	reason: text(REASON_TEXT_MAX),
	options: z.array(text(1_000)).max(20).optional(),
	authority: text(1_000).optional(),
	reversedWhen: text(2_000).optional(),
	/** On a workflow decision only: the step or edge decided, and keep, rewrite or delete (REQ-17 BC-26). */
	node: nodeDecisionSchema.optional(),
});

export type DecisionFields = z.infer<typeof decisionFieldsSchema>;

const DECISION_FIELDS_SHAPE = `{ decision, reason, options?: string[], authority?, reversedWhen?, node?: ${NODE_DECISION_SHAPE} (workflow decisions only) }`;

export const createEntityCommentRequestSchema = z.strictObject({
	intent: z.enum(COMMENT_INTENTS),
	body: z.string().max(COMMENT_BODY_MAX).optional(),
	format: z.enum(["markdown", "html"]).optional(),
	parentId: z.uuid().optional(),
	decision: decisionFieldsSchema.optional(),
	writtenLang: writtenLangSchema.optional(),
});

export type CreateEntityCommentRequest = z.infer<
	typeof createEntityCommentRequestSchema
>;

export const CREATE_ENTITY_COMMENT_SHAPE = `{ intent: ${COMMENT_INTENTS.join(" | ")}, body? (required unless intent is decision), format?: markdown | html, parentId?, decision?: ${DECISION_FIELDS_SHAPE} (required when intent is decision, refused otherwise), ${WRITTEN_LANG_SHAPE} }`;

export const editEntityCommentRequestSchema = z.strictObject({
	/** A correction of what the comment is for (ISS-585): the same comment, its replies kept. */
	intent: z.enum(COMMENT_INTENTS).optional(),
	body: z.string().max(COMMENT_BODY_MAX).optional(),
	format: z.enum(["markdown", "html"]).optional(),
	decision: decisionFieldsSchema.optional(),
	writtenLang: writtenLangSchema.optional(),
});

export type EditEntityCommentRequest = z.infer<
	typeof editEntityCommentRequestSchema
>;

export const EDIT_ENTITY_COMMENT_SHAPE = `{ intent?: ${COMMENT_INTENTS.join(" | ")}, body?, format?: markdown | html, decision?: ${DECISION_FIELDS_SHAPE}, ${WRITTEN_LANG_SHAPE} } — at least one of intent, body or decision; decision only on a decision, and required when intent turns to decision`;

/**
 * Whose decisions a read lists: `people` (the default where a person reads them) keeps those a
 * person made; `agents` those an agent recorded, a master's pass logs among them; `all` both.
 */
export const DECISION_MAKERS = ["people", "agents", "all"] as const;
export type DecisionMaker = (typeof DECISION_MAKERS)[number];
export const DECISION_MAKERS_SHAPE = `by? (${DECISION_MAKERS.join(" | ")}; people by default)`;

/**
 * The project's decisions, newest first, as `forge_decisions` and a requirement's Decisions tab
 * read them. `requirement` (REQ-n or uuid) keeps those on the requirement and on the issues that
 * deliver it; `workflow` (flow or uuid), `issue` (key or uuid) and `who` (a user uuid) keep those
 * on it or by them; `since` bounds when each was made.
 */
export interface ListDecisionsQuery {
	scope?: CommentScope | undefined;
	limit?: number | undefined;
	requirement?: string | undefined;
	workflow?: string | undefined;
	issue?: string | undefined;
	who?: string | undefined;
	/** An ISO date or date-time. */
	since?: string | undefined;
	by?: DecisionMaker | undefined;
}

export interface CommentTargetView {
	scope: CommentScope;
	id: string;
	key: string;
	title: string | null;
}

export interface CommentAuthorView {
	id: string;
	name: string | null;
	agency: "human" | "agent";
}

export interface EntityCommentView {
	id: string;
	target: CommentTargetView;
	intent: CommentIntent;
	body: string | null;
	format: "markdown" | "html";
	decision: DecisionFields | null;
	/** The language the body was written in; null when unknown or withheld. */
	writtenLang: WrittenLang | null;
	parentId: string | null;
	author: CommentAuthorView;
	withheld: boolean;
	edited: boolean;
	createdAt: string;
	updatedAt: string;
	/**
	 * The time the text's own first-line stamp states (`Decision (master, 2026-10-08 23:00Z)`) when
	 * it is later than the record was written: a record that dates itself ahead. Null otherwise.
	 */
	datedAhead: string | null;
}

export interface EntityCommentListResponse {
	comments: EntityCommentView[];
	returned: number;
}

export interface EntityCommentResponse {
	comment: EntityCommentView;
	/**
	 * How a decision's `reversedWhen` on a feedback item or a requirement was read, where it was not
	 * read as a date still to come: `DECISION_UNTIL_CONDITION` or `DECISION_UNTIL_PASSED` (ISS-654).
	 */
	warnings?: string[];
}

export interface DecisionListResponse {
	decisions: EntityCommentView[];
	returned: number;
	limit: number;
	/** Whose decisions are listed. */
	by: DecisionMaker;
	/** How many decisions under the same filters the other makers hold, folded away; 0 when `by` is all. */
	folded: number;
}
