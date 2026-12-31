import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";
import { supportThreadIdSchema } from "./support.js";

export const TREE_NODE_KINDS = [
	"question",
	"proposal",
	"decision",
	"wait",
	"fact",
] as const;
export type TreeNodeKind = (typeof TREE_NODE_KINDS)[number];

export const TREE_NODE_STATES = [
	"open",
	"waiting",
	"decided",
	"closed",
	"dropped",
] as const;
export type TreeNodeState = (typeof TREE_NODE_STATES)[number];

export const TREE_PLACE_ACTS = [
	"open",
	"attach",
	"update",
	"close",
	"reparent",
] as const;
export type TreePlaceAct = (typeof TREE_PLACE_ACTS)[number];

export const TREE_VISIBILITIES = ["private", "group"] as const;
export type TreeVisibility = (typeof TREE_VISIBILITIES)[number];

export const TREE_ASK_STATES = [
	"reserved",
	"sent",
	"answered",
	"withdrawn",
	"expired",
] as const;
export type TreeAskState = (typeof TREE_ASK_STATES)[number];
export const TREE_ASK_OUTSTANDING = ["reserved", "sent"] as const;
export const TREE_ASK_SETTLED_AS = [
	"answered",
	"withdrawn",
	"expired",
] as const;

export const TREE_DECISION_STATES = ["effective", "superseded"] as const;

export const TREE_DECISION_BASES = [
	"stated",
	"precedent",
	"assumption",
] as const;
export type TreeDecisionBasis = (typeof TREE_DECISION_BASES)[number];
export type TreeDecisionState = (typeof TREE_DECISION_STATES)[number];

export const TREE_LIMITS = {
	statementMin: 6,
	statementMax: 600,
	subjectMin: 3,
	subjectMax: 160,
	fieldsMax: 20,
	fieldKeyMax: 40,
	fieldValueMax: 200,
	actsMax: 5,
	evidenceMax: 10,
	copyMinChars: 12,
	listMax: 100,
	archiveIdleDays: 7,
	precedentsMax: 20,
} as const;
export const TREE_ARCHIVE_IDLE_MS = TREE_LIMITS.archiveIdleDays * 86_400_000;

export const TREE_REFUSAL_CODES = [
	/** The message is no inbound message of this conversation. */
	"TREE_MESSAGE_UNKNOWN",
	/** The same (conversation, message, revision) is placed already, as something else. */
	"TREE_PLACEMENT_REVISION_TAKEN",
	/** The statement is the message's own words: a node is the agent's understanding, never a copy. */
	"TREE_STATEMENT_COPIES_MESSAGE",
	/** A structured field holds a value long enough to be message text, or the message itself. */
	"TREE_FIELD_IS_TEXT",
	/** The node named is not in this conversation's tree. */
	"TREE_NODE_UNKNOWN",
	/** The point is closed or dropped: it takes no detail and no move; open a new point. */
	"TREE_NODE_CLOSED",
	/** An effective decision stands on this point or subject: only a new decision of the right person moves it. */
	"TREE_DECISION_HOLDS",
	/** A reparent that would make a point its own ancestor. */
	"TREE_PARENT_CYCLE",
	"TREE_ROOT_SUBJECT_HELD",
	/** The conversation's scope holds several projects and none was named, or the one named is not in it. */
	"TREE_PROJECT_INVALID",
	/** The person is no live person of this conversation. */
	"TREE_PERSON_UNKNOWN",
	/** The person already holds an outstanding ask on this subject: the earlier one and its time are named. */
	"TREE_ASK_OUTSTANDING",
	"TREE_ASK_DECIDED",
	/** The ask named does not exist in this conversation. */
	"TREE_ASK_UNKNOWN",
	/** The ask is settled already and takes no further move. */
	"TREE_ASK_SETTLED",
	"TREE_DECISION_SOURCE_MISSING",
	/** The evidence is not an inbound message of this conversation written by the person who decided. */
	"TREE_DECISION_EVIDENCE_INVALID",
	/** The standing decision was made by another person, and the new one is neither theirs nor an admin's. */
	"TREE_DECISION_NOT_YOURS",
	"TREE_DECISION_REPLACES_MISSING",
	"TREE_DECISION_REPLACES_MISMATCH",
	/** Only a closed or dropped point takes an archive marker: an open one is still in play. */
	"TREE_ARCHIVE_NOT_CLOSED",
	/** An ask still waits on a person at this point: it is never archived while one does. */
	"TREE_ARCHIVE_ASK_WAITING",
	"TREE_ROOM_UNKNOWN",
	"TREE_QUESTION_NOT_ASKABLE",
] as const;
export type TreeRefusalCode = (typeof TREE_REFUSAL_CODES)[number];

/** The rest answer 422. */
export const TREE_REFUSAL_STATUSES = {
	TREE_ROOM_UNKNOWN: 404,
	TREE_MESSAGE_UNKNOWN: 404,
	TREE_NODE_UNKNOWN: 404,
	TREE_ASK_UNKNOWN: 404,
	TREE_PLACEMENT_REVISION_TAKEN: 409,
	TREE_NODE_CLOSED: 409,
	TREE_ROOT_SUBJECT_HELD: 409,
	TREE_DECISION_HOLDS: 409,
	TREE_ASK_OUTSTANDING: 409,
	TREE_ASK_DECIDED: 409,
	TREE_ASK_SETTLED: 409,
	TREE_DECISION_NOT_YOURS: 403,
	TREE_DECISION_REPLACES_MISMATCH: 409,
	TREE_ARCHIVE_NOT_CLOSED: 409,
	TREE_ARCHIVE_ASK_WAITING: 409,
} as const satisfies RefusalStatuses<TreeRefusalCode>;

export interface TreeRefusal {
	code: TreeRefusalCode;
	path: string;
	detail: string;
}

export const treeRoomUnknown = (conversation: string): TreeRefusal => ({
	code: "TREE_ROOM_UNKNOWN",
	path: "/conversation",
	detail: `conversation ${conversation} does not exist: name the id of a room this tree holds`,
});

const statementSchema = z
	.string()
	.trim()
	.min(TREE_LIMITS.statementMin)
	.max(TREE_LIMITS.statementMax);

/** Exact identifiers, amounts and names: kept as given, never paraphrased into the statement. */
export const treeFieldsSchema = z
	.record(
		z.string().trim().min(1).max(TREE_LIMITS.fieldKeyMax),
		z.union([
			z.string().max(TREE_LIMITS.fieldValueMax),
			z.number(),
			z.boolean(),
		]),
	)
	.refine((f) => Object.keys(f).length <= TREE_LIMITS.fieldsMax, {
		message: `at most ${TREE_LIMITS.fieldsMax} fields`,
	});
export type TreeFields = z.infer<typeof treeFieldsSchema>;

const kindSchema = z.enum(TREE_NODE_KINDS);

export const treePlaceActSchema = z.discriminatedUnion("act", [
	z.strictObject({
		act: z.literal("open"),
		kind: kindSchema,
		statement: statementSchema,
		project: z.uuid().optional(),
		fields: treeFieldsSchema.optional(),
	}),
	z.strictObject({
		act: z.literal("attach"),
		node: z.uuid(),
		kind: kindSchema,
		statement: statementSchema,
		fields: treeFieldsSchema.optional(),
	}),
	z
		.strictObject({
			act: z.literal("update"),
			node: z.uuid(),
			kind: kindSchema.optional(),
			statement: statementSchema.optional(),
			fields: treeFieldsSchema.optional(),
		})
		.refine(
			(a) =>
				a.kind !== undefined ||
				a.statement !== undefined ||
				a.fields !== undefined,
			{ message: "an update names what it changes: kind, statement or fields" },
		),
	z.strictObject({
		act: z.literal("close"),
		node: z.uuid(),
		// status-tuple: differs — these are the two states a tree point can end in, not issue statuses
		state: z.enum(["closed", "dropped"]),
	}),
	z.strictObject({
		act: z.literal("reparent"),
		node: z.uuid(),
		/** The new primary parent, or null to make the point a root. */
		parent: z.uuid().nullable(),
	}),
]);
export type TreePlaceActRequest = z.infer<typeof treePlaceActSchema>;

export const PLACE_SHAPE =
	"{ message: <transcript message id>, revision?: 1.., acts: [{ act: open, kind, statement, project?, fields? } | { act: attach, node, kind, statement, fields? } | { act: update, node, kind?, statement?, fields? } | { act: close, node, state: closed | dropped } | { act: reparent, node, parent: <node id> | null }] }";
export const placeRequestSchema = z.strictObject({
	/** The transcript's own id for the inbound message (`conversation_messages.id`), never its text. */
	message: z.uuid(),
	/** The placement's revision of this message: placing the same revision twice yields the same nodes. */
	revision: z.number().int().min(1).max(1000).default(1),
	acts: z.array(treePlaceActSchema).min(1).max(TREE_LIMITS.actsMax),
});
export type PlaceRequest = z.infer<typeof placeRequestSchema>;

export const RESERVE_ASK_SHAPE =
	"{ person: <participant id, user id or external key>, subject, statement, project?, node?, opensPoint?: true, question?: <the open question's id> }";
export const TREE_ASK_OTHER_MATTER =
	"Another project's ask never holds yours. To ask this person about a different matter now, send `opensPoint: true` (`ask.opensPoint` on a master post), or name its point in `node`";

export const reserveAskRequestSchema = z.strictObject({
	person: z.string().trim().min(1).max(200),
	/** What the ask is about, in a few words: one outstanding ask per person, project and subject. */
	subject: z
		.string()
		.trim()
		.min(TREE_LIMITS.subjectMin)
		.max(TREE_LIMITS.subjectMax),
	/** What is asked, in the agent's own words. */
	statement: statementSchema,
	project: z.uuid().optional(),
	node: z.uuid().optional(),
	opensPoint: z.literal(true).optional(),
	question: z.uuid().optional(),
});
export type ReserveAskRequest = z.infer<typeof reserveAskRequestSchema>;

export const SENT_ASK_SHAPE =
	"{ message?: <the transcript message that carried it> }";
export const sentAskRequestSchema = z.strictObject({
	message: z.uuid().optional(),
});
export type SentAskRequest = z.infer<typeof sentAskRequestSchema>;

export const SETTLE_ASK_SHAPE =
	"{ state: answered | withdrawn | expired, message?: <the answering transcript message> }";
export const settleAskRequestSchema = z.strictObject({
	state: z.enum(TREE_ASK_SETTLED_AS),
	message: z.uuid().optional(),
});
export type SettleAskRequest = z.infer<typeof settleAskRequestSchema>;

export const RECORD_DECISION_SHAPE =
	"{ decidedBy: <participant id, user id or external key>, subject, statement, evidence: [<transcript message ids written by decidedBy>], kind?: <the kind of choice, a few words>, basis?: stated | precedent | assumption, replaces?: <the standing decision's id, required where one stands>, scope?, project?, node?, conditions?: <required for precedent and assumption: the precedent cited or the assumption made> }";
export const recordDecisionRequestSchema = z
	.strictObject({
		decidedBy: z.string().trim().min(1).max(200),
		subject: z
			.string()
			.trim()
			.min(TREE_LIMITS.subjectMin)
			.max(TREE_LIMITS.subjectMax),
		kind: z
			.string()
			.trim()
			.min(TREE_LIMITS.subjectMin)
			.max(TREE_LIMITS.subjectMax)
			.optional(),
		/** What was decided, in the agent's own words. */
		statement: statementSchema,
		/** The messages the person decided in: at least one, each written by them. */
		evidence: z
			.array(
				z.uuid({
					message:
						"evidence takes transcript message ids (uuid); resolve a chat's own message id with GET /api/conversations/<id>/tree/message?externalId=<chat id>",
				}),
			)
			.max(TREE_LIMITS.evidenceMax)
			.default([]),
		/** Where it holds ("project" by default): a site, an order, a release. */
		scope: z.string().trim().min(1).max(TREE_LIMITS.subjectMax).optional(),
		basis: z.enum(TREE_DECISION_BASES).default("stated"),
		replaces: z.uuid().optional(),
		project: z.uuid().optional(),
		node: z.uuid().optional(),
		conditions: statementSchema.optional(),
	})
	.refine((r) => r.basis === "stated" || r.conditions !== undefined, {
		path: ["conditions"],
		message:
			"a decision the agent made on a precedent or an assumption names which in `conditions`",
	});
export type RecordDecisionRequest = z.infer<typeof recordDecisionRequestSchema>;

/** `archived`: absent leaves archived points out, `include` adds them, `only` lists just them. */
export const TREE_ARCHIVED_READS = ["include", "only"] as const;

export const TREE_NODES_SHAPE =
	"?state=open|waiting|decided|closed|dropped (repeatable), ?archived=include|only, ?across=room, ?after=<the `next` of the page before>";
export const treeNodesQuerySchema = z.strictObject({
	state: z
		.union([z.enum(TREE_NODE_STATES), z.array(z.enum(TREE_NODE_STATES))])
		.optional(),
	archived: z.enum(TREE_ARCHIVED_READS).optional(),
	across: z.literal("room").optional(),
	after: z.uuid().optional(),
});

export const TREE_BRANCH_SHAPE =
	"?message=<transcript message id> | ?node=<point id>, ?archived=include";
export const treeBranchQuerySchema = z
	.strictObject({
		/** The branch a message was placed on: what you read before answering it. */
		message: z.uuid().optional(),
		/** The branch of any point of the room, to read an earlier or a later one. */
		node: z.uuid().optional(),
		archived: z.enum(["include"]).optional(),
	})
	.refine((q) => (q.message === undefined) !== (q.node === undefined), {
		message: "name exactly one of message and node",
	});

export const TREE_MESSAGE_SHAPE = "?externalId=<the transport's own message id, as the chat shows it>";
export const treeMessageQuerySchema = z.strictObject({
	externalId: z.string().trim().min(1).max(200),
});

export const TREE_ARCHIVE_SHAPE = "{ marked: true | false }";
export const archiveRequestSchema = z.strictObject({
	/** True puts the archive marker on a closed point; false takes it off again. */
	marked: z.boolean(),
});
export type ArchiveRequest = z.infer<typeof archiveRequestSchema>;

export const TREE_PRECEDENTS_SHAPE =
	"?kind=<kind of choice>, ?subject=<words of the case>, ?person=<participant id, user id or external key>, ?project=<project id> (name at least one of kind, subject, person)";
export const treePrecedentsQuerySchema = z
	.strictObject({
		kind: z
			.string()
			.trim()
			.min(TREE_LIMITS.subjectMin)
			.max(TREE_LIMITS.subjectMax)
			.optional(),
		subject: z
			.string()
			.trim()
			.min(TREE_LIMITS.subjectMin)
			.max(TREE_LIMITS.subjectMax)
			.optional(),
		person: z.string().trim().min(1).max(200).optional(),
		project: z.uuid().optional(),
	})
	.refine(
		(q) =>
			q.kind !== undefined || q.subject !== undefined || q.person !== undefined,
		{ message: "name at least one of kind, subject and person" },
	);

export interface TreeNodeView {
	id: string;
	conversation: string;
	project: string | null;
	kind: TreeNodeKind;
	state: TreeNodeState;
	statement: string;
	fields: TreeFields;
	parent: string | null;
	visibility: TreeVisibility;
	/** The transcript message that opened the point. */
	bornMessage: string;
	lastTouchedAt: string;
	createdAt: string;
	/** Set once a closed point was marked for the archive; it leaves the default read after one idle interval. */
	archiveMarkedAt: string | null;
	/** True where the marker is set, the point is closed or dropped, and it has been idle one interval. */
	archived: boolean;
}

export interface TreePlacedView {
	act: TreePlaceAct;
	node: TreeNodeView;
}

export interface PlaceView {
	message: string;
	revision: number;
	/** True where this (message, revision) was placed already: nothing new was written. */
	already: boolean;
	placed: TreePlacedView[];
}

export interface TreeAskView {
	id: string;
	conversation: string;
	project: string;
	person: string;
	personLabel: string | null;
	subject: string;
	statement: string;
	node: string | null;
	state: TreeAskState;
	visibility: TreeVisibility;
	reservedAt: string;
	sentAt: string | null;
	settledAt: string | null;
	question?: string | null;
}

export interface TreeDecisionView {
	id: string;
	conversation: string;
	project: string;
	scope: string;
	subject: string;
	statement: string;
	conditions: string | null;
	decidedBy: string;
	decidedByLabel: string | null;
	/** The kind of choice it settles, as its recorder worded it; null where none was named. */
	kind: string | null;
	basis: TreeDecisionBasis;
	evidence: string[];
	node: string | null;
	state: TreeDecisionState;
	visibility: TreeVisibility;
	supersededBy: string | null;
	decidedAt: string;
	recordedAt: string;
	sourceMessage: string | null;
	saidAt: string | null;
}

export interface TreeNodesView {
	nodes: TreeNodeView[];
	capped: boolean;
	next: string | null;
}

/** A decision that stands, with how it matched the case a lookup was made for. */
export interface TreePrecedentView extends TreeDecisionView {
	matchedOn: ("kind" | "subject" | "person")[];
}

export interface TreePrecedentsView {
	precedents: TreePrecedentView[];
	/** Where the rest of the precedents live: the owner's agreed ones are rules, read apart from the ledger. */
	alsoRead: string;
}

export interface TreeBranchView {
	/** The message the branch was read for; null where it was read for a point by `node`. */
	message: { id: string; seq: number; placed: boolean; content: string } | null;
	/** The root-to-point path of the point the message was placed on, or empty where it is unplaced. */
	path: TreeNodeView[];
	/** The path's last point's own details, archived ones left out unless `archived=include`. */
	details: TreeNodeView[];
	/** How many archived details the read left out: fetch them with `archived=include`. */
	archivedLeftOut: number;
	openAsks: TreeAskView[];
	decisions: TreeDecisionView[];
}

export interface UnplacedView {
	conversation: string;
	/** Inbound messages no placement has completed, oldest first. */
	messages: { id: string; seq: number; at: string }[];
	limit: number;
	capped: boolean;
}

export const CONVERSATION_TREE_ROUTES = {
	/** POST: place an inbound message (`placeRequestSchema`). */
	place: "/api/conversations/:id/tree/place",
	/** GET: the room's points (`treeNodesQuerySchema`). */
	nodes: "/api/conversations/:id/tree/nodes",
	/** GET: one message's (or one point's) branch, its path, open asks and effective decisions (`treeBranchQuerySchema`). */
	branch: "/api/conversations/:id/tree/branch",
	message: "/api/conversations/:id/tree/message",
	/** GET: the inbound messages not yet placed. */
	unplaced: "/api/conversations/:id/tree/unplaced",
	/** GET: the visible open asks. POST: reserve a slot before asking (`reserveAskRequestSchema`). */
	asks: "/api/conversations/:id/tree/asks",
	/** POST: the ask was sent (`sentAskRequestSchema`). */
	askSent: "/api/conversations/:id/tree/asks/:askId/sent",
	/** POST: the ask is settled (`settleAskRequestSchema`). */
	askSettle: "/api/conversations/:id/tree/asks/:askId/settle",
	/** GET: the visible effective decisions. POST: record one (`recordDecisionRequestSchema`). */
	decisions: "/api/conversations/:id/tree/decisions",
	/** GET: the precedents that cover a case, by kind of choice, subject and person (`treePrecedentsQuerySchema`). */
	precedents: "/api/conversations/:id/tree/precedents",
	/** POST: put the archive marker on a closed point, or take it off (`archiveRequestSchema`). */
	archive: "/api/conversations/:id/tree/nodes/:node/archive",
} as const;

export const answerQuestionDoorSchema = z.strictObject({
	question: z.uuid().describe("the open question, by the id the turn listed"),
	message: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe("the message that answers it: the `place` id or the chat id you were handed"),
	option: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe("for a choice, the id of the option the message picks"),
	answer: z
		.string()
		.trim()
		.min(1)
		.max(4000)
		.optional()
		.describe(
			"for an option that takes words, the person's words; with no `option`, the message's words verbatim, which pick none of the options",
		),
});

export const placeAnswerSchema = answerQuestionDoorSchema.omit({ message: true });
export const supportPlaceRequestSchema = placeRequestSchema.extend({
	answers: z.array(placeAnswerSchema).min(1).max(5).optional(),
});
export type SupportPlaceRequest = z.infer<typeof supportPlaceRequestSchema>;

export const SUPPORT_TREE_DOORS = [
	"place",
	"ask",
	"sent",
	"settle",
	"decision",
	"branch",
	"precedents",
	"incident",
	"answer",
] as const;
export type SupportTreeDoor = (typeof SUPPORT_TREE_DOORS)[number];

export const SUPPORT_TREE_SHAPE =
	"{ thread, door: place | ask | sent | settle | decision | branch | precedents | incident | answer, askId?: <ask id> (sent, settle), payload: the door's own request (read the guide channel-tree) }";

export const supportTreeRequestSchema = z.strictObject({
	thread: supportThreadIdSchema.describe(
		"the thread whose conversation holds the tree, as you were handed it",
	),
	door: z
		.enum(SUPPORT_TREE_DOORS)
		.describe(
			"place a message you were handed, reserve an ask before you question a person, mark it sent or settled, record a decision, read a branch or the precedents, record a room incident, or record a person's message as the answer to an open product question of the thread",
		),
	askId: z.uuid().optional().describe("the ask's id: sent and settle name it"),
	payload: z
		.record(z.string(), z.unknown())
		.describe(
			"the door's own request, or for branch and precedents its query: the fields guide `channel-tree` and the capability card of the door name; `tree.message` of a handed message is the `message` of a place",
		),
});
export type SupportTreeRequest = z.infer<typeof supportTreeRequestSchema>;
