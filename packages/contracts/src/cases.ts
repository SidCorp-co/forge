// The case conversation record (ISS-1536, REQ-110): one need, talked through inside Forge by the
// seats it names. A case is internal: nothing of it is mirrored into any outside chat. This file is
// the record's vocabularies, its refusals, its doors and the request and view shapes both doors
// share; the guards are `packages/core/src/cases/rules.ts`, the writes `service.ts`.

import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";

/**
 * The seats of a case. The asker is the person a room agent serves and only ever speaks through it;
 * the room agent and the project master are the project's own; the owner decides; a peer master is
 * another project's master, seated when the work crosses; the approver decides the case's server order.
 */
export const CASE_ROLES = [
	"asker",
	"room_agent",
	"master",
	"owner",
	"peer_master",
	"approver",
	"admin_agent",
] as const;
export type CaseRole = (typeof CASE_ROLES)[number];

/** The seats that may say something: the asker has no voice of its own. */
export const CASE_SPEAKING_ROLES = [
	"room_agent",
	"master",
	"owner",
	"peer_master",
	"approver",
	"admin_agent",
] as const;

/** Open: nobody is owed an answer. Waiting: one named seat is. Resolved: terminal, with its outcome. */
export const CASE_STATES = ["open", "waiting", "resolved"] as const;
export type CaseState = (typeof CASE_STATES)[number];

/** What a message did to the case. */
export const CASE_MOVES = [
	"say",
	"wait",
	"resolve",
	"overtaken",
	"withdrawn",
] as const;
export type CaseMove = (typeof CASE_MOVES)[number];

/** The permission a seat's say needs, on the project the seat acts for. */
export const CASE_ROLE_PERMISSION = {
	room_agent: "project.write",
	master: "project.write",
	peer_master: "project.write",
	owner: "project.admin",
	approver: "servers.approve",
	admin_agent: "project.admin",
} as const satisfies Record<(typeof CASE_SPEAKING_ROLES)[number], string>;

export const CASE_LIMITS = {
	titleMax: 200,
	bodyMax: 8_000,
	outcomeMax: 4_000,
	evidenceMax: 2_000,
	optionsMin: 2,
	optionsMax: 6,
} as const;

export const CASE_REFUSAL_CODES = [
	/** The case does not exist, or is another project's than the path names. */
	"CASE_NOT_FOUND",
	/** The caller said as a seat the case does not hold. */
	"CASE_SAYER_NOT_PARTICIPANT",
	/** The asker speaks only through the room agent. */
	"CASE_ROLE_CANNOT_SAY",
	/** The caller's grants do not reach the seat they said as. */
	"CASE_ROLE_NOT_HELD",
	/** A resolved case takes no say, no wait and no new seat. */
	"CASE_RESOLVED",
	/** The case waits on another seat: only that seat's say moves it. */
	"CASE_NOT_YOURS_TO_MOVE",
	/** A wait names a seat the case does not hold, or the saying seat itself. */
	"CASE_WAIT_TARGET_INVALID",
	/** A message cannot both wait on a seat and resolve the case. */
	"CASE_MOVE_CONFLICT",
	/** Waiting on the owner carries options and a recommendation. */
	"CASE_ESCALATION_NEEDS_OPTIONS",
	/** A follow-up time names a moment already past. */
	"CASE_FOLLOW_UP_PAST",
	/** Resolving names its outcome. */
	"CASE_OUTCOME_REQUIRED",
	/** The seat is already on the case. */
	"CASE_SEAT_TAKEN",
	/** A peer master is another project's: its seat names that project, and never the case's own. */
	"CASE_PEER_PROJECT_INVALID",
	"CASE_OVERTAKEN_EVIDENCE_REQUIRED",
	"CASE_OVERTAKEN_NO_OWNER_WAIT",
	"CASE_NOTHING_TO_TAKE_UP",
	"CASE_WITHDRAW_NOT_RAISER",
	"CASE_WITHDRAW_NO_WAIT",
	"CASE_WITHDRAW_REASON_REQUIRED",
	"CASE_WITHDRAW_EVIDENCE_REQUIRED",
	"CASE_APPROVER_ORDER_REQUIRED",
	"CASE_APPROVER_ORDER_NOT_WAITING",
] as const;
export type CaseRefusalCode = (typeof CASE_REFUSAL_CODES)[number];

/** The rest answer 422. */
export const CASE_REFUSAL_STATUSES = {
	CASE_NOT_FOUND: 404,
	CASE_SAYER_NOT_PARTICIPANT: 403,
	CASE_ROLE_CANNOT_SAY: 403,
	CASE_ROLE_NOT_HELD: 403,
	CASE_RESOLVED: 409,
	CASE_NOT_YOURS_TO_MOVE: 409,
	CASE_SEAT_TAKEN: 409,
	CASE_OVERTAKEN_NO_OWNER_WAIT: 409,
	CASE_NOTHING_TO_TAKE_UP: 409,
	CASE_WITHDRAW_NOT_RAISER: 409,
	CASE_WITHDRAW_NO_WAIT: 409,
	CASE_APPROVER_ORDER_NOT_WAITING: 409,
} as const satisfies RefusalStatuses<CaseRefusalCode>;

export interface CaseRefusal {
	code: CaseRefusalCode;
	path: string;
	detail: string;
}

export function overtakenEntry<T extends { seq: number; move: CaseMove }>(
	log: readonly T[],
	roleOf: (entry: T) => CaseRole,
): T | undefined {
	const bySeq = [...log].sort((a, b) => b.seq - a.seq);
	const record = bySeq.find((e) => e.move === "overtaken");
	const after = bySeq.find((e) => e.move === "wait" || roleOf(e) === "owner");
	return record && !(after && after.seq > record.seq) ? record : undefined;
}

export const ADMIN_AGENT_CASE_ROUTE =
	'open a case (POST /api/projects/<id>/cases, or support.case_say in a room) with waitOn: { role: "admin_agent" } seated, options and a recommendation: it stands in that agent\'s Needs you, not the owner\'s';
export const ORCHESTRATOR_CASE_DOOR = `the orchestrator is no seat of its own: as an agent holding project.admin it is the admin_agent seat, so ${ADMIN_AGENT_CASE_ROUTE}; wait on { role: "owner" } only after that agent refused or could not, saying what it said`;
const NAMES_THE_ORCHESTRATOR = /^(?:orchestrator|operator)$/i;

export const CASE_SEAT_PROJECT_READ =
	"a seat names another project by its uuid, never its slug or name: GET /api/projects/<id>/ecosystems (`<id>` your own project) lists each project linked to yours as `memberships[].peers[].project.id`. A project not listed there is linked first, as HANDOFF_NOT_LINKED says: an admin of the organization stewarding your ecosystem invites it (POST /api/ecosystems/<ecosystem>/invitations) and an admin of that project accepts; ask for that, then seat it";

/** A seat: a role, and for a peer master the project it acts for. */
export const caseSeatSchema = z.strictObject({
	role: z.enum(CASE_ROLES, {
		error: (issue) =>
			`${JSON.stringify(issue.input)} is not a case seat: one of ${CASE_ROLES.join("|")}${
				typeof issue.input === "string" &&
				NAMES_THE_ORCHESTRATOR.test(issue.input)
					? `; ${ORCHESTRATOR_CASE_DOOR}`
					: ""
			}`,
	}),
	projectId: z
		.uuid({
			error: (issue) =>
				`${JSON.stringify(issue.input)} is no project id: ${CASE_SEAT_PROJECT_READ}`,
		})
		.optional(),
});
export type CaseSeat = z.infer<typeof caseSeatSchema>;

const optionSchema = z.strictObject({
	label: z.string().trim().min(1).max(200),
	detail: z.string().trim().min(1).max(1_000).optional(),
});
export type CaseOption = z.infer<typeof optionSchema>;

const bodySchema = z.string().trim().min(1).max(CASE_LIMITS.bodyMax);
/** Any role may be named: the asker is refused by name (`CASE_ROLE_CANNOT_SAY`), not by the shape. */
const asSchema = z.enum(CASE_ROLES);

export const OPEN_CASE_SHAPE =
	"{ title, as: room_agent | master | owner, message, seats?: [{ role, projectId? }], order?: <waiting server order id, seats the approver>, waitOn?: { role, projectId? }, options?, recommendation?, followUpAt? }";
export const openCaseRequestSchema = z.strictObject({
	title: z.string().trim().min(3).max(CASE_LIMITS.titleMax),
	/** The opener's seat, on the project the path names: a peer master is seated by another seat, never opens. */
	as: asSchema,
	message: bodySchema,
	seats: z.array(caseSeatSchema).max(8).optional(),
	order: z.uuid().optional(),
	/** The opening message may already wait on a seat the case holds: one message, one move (ISS-1536 phase 2). */
	waitOn: caseSeatSchema.optional(),
	options: z
		.array(optionSchema)
		.min(CASE_LIMITS.optionsMin)
		.max(CASE_LIMITS.optionsMax)
		.optional(),
	recommendation: z.string().trim().min(1).max(1_000).optional(),
	followUpAt: z.iso.datetime().optional(),
});
export type OpenCaseRequest = z.infer<typeof openCaseRequestSchema>;

export const SAY_CASE_SHAPE =
	"{ as, projectId? (a peer master's own), body, waitOn?: { role, projectId? }, options?: [{ label, detail? }], recommendation?, followUpAt?, resolve?: { outcome }, answeredIn?: <seq>, overtaken?: { evidence }, takeUp?: true, withdraw?: { reason, evidence } }";
export const sayCaseRequestSchema = z.strictObject({
	as: asSchema,
	projectId: z.uuid().optional(),
	body: bodySchema,
	waitOn: caseSeatSchema.optional(),
	options: z
		.array(optionSchema)
		.min(CASE_LIMITS.optionsMin)
		.max(CASE_LIMITS.optionsMax)
		.optional(),
	recommendation: z.string().trim().min(1).max(1_000).optional(),
	followUpAt: z.iso.datetime().optional(),
	/** Absent or blank, the outcome is refused by name (`CASE_OUTCOME_REQUIRED`). */
	resolve: z
		.strictObject({
			outcome: z.string().trim().max(CASE_LIMITS.outcomeMax).optional(),
		})
		.optional(),
	answeredIn: z
		.number()
		.int()
		.min(1)
		.optional()
		.describe(
			"the seq of this case's log entry holding the owner's answer, written after his current wait began (his say, or the room agent's say recording it): the case's own master resolves a case waiting on him citing it",
		),
	overtaken: z
		.strictObject({
			evidence: z.string().trim().max(CASE_LIMITS.evidenceMax).optional(),
		})
		.optional()
		.describe(
			"the case's own master records that later events overtook its wait: body says what did, evidence names the issue, release, sha or log entry that shows it. A wait on the owner stays his to take up, listed apart; a wait on any other seat ends, and the follow-up clears",
		),
	takeUp: z
		.literal(true)
		.optional()
		.describe(
			"the owner takes up his wait recorded as overtaken: it is listed again and stays his to answer",
		),
	withdraw: z
		.strictObject({
			reason: z.string().trim().max(CASE_LIMITS.evidenceMax).optional(),
			evidence: z.string().trim().max(CASE_LIMITS.evidenceMax).optional(),
		})
		.optional()
		.describe(
			"the seat that raised the current wait takes it back: reason says why it no longer holds, evidence is a message id, link or record id showing it; both required, and it stands alone",
		),
});
export type SayCaseRequest = z.infer<typeof sayCaseRequestSchema>;

export const JOIN_CASE_SHAPE =
	"{ as, projectId? (a peer master's own), seat: { role, projectId? } }";
export const joinCaseRequestSchema = z.strictObject({
	as: asSchema,
	projectId: z.uuid().optional(),
	seat: caseSeatSchema,
});
export type JoinCaseRequest = z.infer<typeof joinCaseRequestSchema>;

export const LIST_CASES_SHAPE =
	"?state=open|waiting|resolved (repeatable), ?waitingOn=<role>";
export const listCasesQuerySchema = z.strictObject({
	state: z
		.union([z.enum(CASE_STATES), z.array(z.enum(CASE_STATES))])
		.optional(),
	waitingOn: z.enum(CASE_ROLES).optional(),
});

export const READ_CASE_SHAPE = "?after=<seq> (only the messages past it)";
export const readCaseQuerySchema = z.strictObject({
	after: z.coerce.number().int().min(0).optional(),
});

export interface CaseParticipantView {
	role: CaseRole;
	projectId: string;
	joinedAt: string;
}

export interface CaseMessageView {
	seq: number;
	by: { role: CaseRole; projectId: string; userId: string | null };
	move: CaseMove;
	body: string;
	options: CaseOption[] | null;
	recommendation: string | null;
	evidence: string | null;
	reason?: string;
	at: string;
}

export interface CaseSummary {
	id: string;
	projectId: string;
	title: string;
	state: CaseState;
	/** The seat the case waits on, while it does. */
	waitingOn: { role: CaseRole; projectId: string } | null;
	followUpAt: string | null;
	outcome: string | null;
	openedBy: CaseRole;
	order: string | null;
	messages: number;
	createdAt: string;
	updatedAt: string;
}

export interface CaseRoomMessage {
	rid: string;
	thread: string;
	message: string;
}

export const CASE_NO_ORIGIN =
	"no member's room message is recorded for this case";

export interface CaseView extends CaseSummary {
	origin: CaseRoomMessage | { none: string };
	participants: CaseParticipantView[];
	log: CaseMessageView[];
}

export const CASE_ROUTES = {
	/** GET: the project's cases (`listCasesQuerySchema`). POST: open one (`openCaseRequestSchema`). */
	ofProject: "/api/projects/:id/cases",
	/** GET: one case with its seats and its ordered log (`readCaseQuerySchema`). */
	get: "/api/cases/:caseId",
	/** POST: a seat says something, and may move the case (`sayCaseRequestSchema`). */
	messages: "/api/cases/:caseId/messages",
	/** POST: a seat adds another (`joinCaseRequestSchema`). */
	participants: "/api/cases/:caseId/participants",
} as const;

/**
 * The case door on MCP (`forge_cases`, ISS-1536 phase 2): each action calls what its REST route calls,
 * so a master, the owner, the orchestrator and an MCP client work the same case the room agent does.
 */
export const CASES_TOOL_READS = ["list", "read"] as const;
export const CASES_TOOL_WRITES = ["open", "say", "join"] as const;
export const CASES_TOOL_ACTIONS = [
	...CASES_TOOL_READS,
	...CASES_TOOL_WRITES,
] as const;
