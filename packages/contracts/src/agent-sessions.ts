// The codes an agent session, its turns and its attachments are refused by, in the refusal envelope.
import type { RefusalStatuses } from "./refusal.js";

export const AGENT_SESSION_REFUSAL_CODES = [
	"AGENT_SESSION_REFUSED",
	"SESSION_RUNNING",
	/** Stop on a session with no turn running (ISS-1268). */
	"SESSION_NOT_RUNNING",
	/** A message sent into a running turn carries text only; files go with a turn of their own (ISS-1268). */
	"STEER_ATTACHMENTS_UNSUPPORTED",
	"SESSION_BUSY",
	"SESSION_STALE",
	"SESSION_CANCELLED",
	"SESSION_TERMINATED",
	"SESSION_OWNER_FORBIDDEN",
	"AGENT_CHAT_OWNER_FORBIDDEN",
	"CONVERSATION_TURN_ASKER_ONLY",
	"TURN_STALE",
	"TURN_NOT_USER",
	"NO_PROMPT",
	"NO_DISPATCHABLE_PROMPT",
	"SEQ_TAKEN_BY_CORE",
	"NO_CLAUDE_CLIENT",
	"CHECKOUT_UNBOUND",
	"RUNNER_OUTDATED",
	"BOX_CANNOT_CONFINE_CHAT",
	/** A turn that shows its checkout read-only, not at all, or as a build working copy, on a box that cannot (REQ-75 r5). */
	"BOX_CANNOT_SCOPE_CHECKOUT",
	"NO_LIVE_SESSION",
	"SESSION_PARKED",
	"NO_DEVICE",
	"SEND_SEQ_UNKNOWN",
	"SEND_ALREADY_SETTLED",
	/** A `session.send` naming no `from` or no `authority` it carries (ISS-1268 B4). */
	"SESSION_SEND_FROM_MISSING",
	"ATTACHMENT_NOT_IN_SESSION",
	"SESSION_METADATA_CORE_OWNED",
] as const;

export type AgentSessionRefusalCode =
	(typeof AGENT_SESSION_REFUSAL_CODES)[number];
export const AGENT_SESSION_REFUSAL_STATUSES = {
	SESSION_STALE: 409,
	SESSION_NOT_RUNNING: 409,
	TURN_STALE: 409,
	SEQ_TAKEN_BY_CORE: 409,
	SESSION_CANCELLED: 409,
	SEND_SEQ_UNKNOWN: 404,
	SEND_ALREADY_SETTLED: 409,
	CONVERSATION_TURN_ASKER_ONLY: 403,
} as const satisfies RefusalStatuses<AgentSessionRefusalCode>;

/**
 * Who a message core sends into a live session is from (ISS-1268 B4), and so how the box frames it
 * for the agent: `owner`, the words of a person holding owner or admin on the session's project,
 * quoted exactly (framed as that person's instruction); `core`, Forge's own composition, a nudge, a
 * brief or a notice of a fact Forge recorded (delivered as written); `peer`, anybody else's words, an
 * agent's or a person's not quoted exactly (framed as a teammate's request, never an approval).
 */
export const SESSION_SEND_AUTHORITIES = ["owner", "core", "peer"] as const;
export type SessionSendAuthority = (typeof SESSION_SEND_AUTHORITIES)[number];

/** Who a send is from: a display name, never an id, and the authority the words carry. */
export interface SessionSendFrom {
	from: string;
	authority: SessionSendAuthority;
}

/** The `session.send` frame core sends a box (RFC 0003), as `runner-daemon/src/inbox.rs:SendFrame` reads it. */
export interface SessionSendFrame extends SessionSendFrom {
	sessionId: string;
	seq: number;
	kind: "work" | "answer" | "inject" | "checkpoint" | "cancel";
	body?: string | undefined;
	deadlineMs: number;
	jobId?: string | undefined;
}

/** The metadata key a session carries when its answer belongs to a conversation turn. */
export const CONVERSATION_AGENT_MARKER = "conversationAgent";

/** Who asked, as a session's metadata carries it so a failover can mint again. */
export interface SessionAsker {
	userId: string;
	viaTokenId: string | null;
}

export function readSessionAsker(raw: unknown): SessionAsker | null {
	const m = raw as { userId?: unknown; viaTokenId?: unknown } | null;
	if (!m || typeof m.userId !== "string") return null;
	return {
		userId: m.userId,
		viaTokenId: typeof m.viaTokenId === "string" ? m.viaTokenId : null,
	};
}

/** `agent_sessions.kind` of a box's standing master session. */
export const MASTER_SESSION_KIND = "master";
/** `agent_sessions.kind` of a run a master declared on its box. */
export const RUN_SESSION_KIND = "run_session";
export const RUN_ISSUES_METADATA_KEY = "runIssues";
export const RUN_GROUP_METADATA_KEY = "runGroup";
export const RUN_ISSUE_STATUSES_METADATA_KEY = "runIssueStatuses";
/** On a queued declaration, the refusal it waits behind: `{code, gate, detail, at, attempts}`. */
export const RUN_DECLARATION_REFUSAL_METADATA_KEY = "declarationRefusal";
/** What each carried issue was given when the run opened (`run-standing.ts:RunGiven`); nothing rewrites it. */
export const RUN_GIVEN_METADATA_KEY = "runGiven";
/** On a run lent past its project's subagent slots, why it was lent, as core's slot rule said it (ISS-1420). */
export const RUN_LENT_METADATA_KEY = "runLent";
export const RUN_REPORT_UNHELD_METADATA_KEY = "reportUnheld";
/** On a run over requirements rather than issues, their keys (`["REQ-76"]`, ISS-735, ISS-2094). */
export const RUN_REQUIREMENT_METADATA_KEY = "runRequirement";
export const RUN_REQUEST_METADATA_KEY = "runRequest";

export interface RunRequest {
	id: string;
	messageId: string | null;
	rid: string;
	thread: string;
}

export function runRequestOf(value: unknown): RunRequest | null {
	if (!value || typeof value !== "object") return null;
	const v = value as Record<string, unknown>;
	if (typeof v.id !== "string" || typeof v.rid !== "string" || typeof v.thread !== "string") return null;
	return { id: v.id, messageId: typeof v.messageId === "string" ? v.messageId : null, rid: v.rid, thread: v.thread };
}

export function runRequirementsOf(value: unknown): string[] {
	const said = Array.isArray(value) ? value : [value];
	return said.filter((k): k is string => typeof k === "string" && k !== "");
}
/**
 * On a run a PERSON declared for review (`POST /api/projects/:id/review-runs`), who declared it, the
 * one testing profile it reads and when it ends (`ReviewRunDeclaration`). A run a master declared
 * carries none.
 */
export const REVIEW_RUN_METADATA_KEY = "reviewRun";
/** How long a review run lives when its declaration names no length, in minutes. */
export const REVIEW_RUN_DEFAULT_MINUTES = 30;
/** The longest a review run may be declared for, in minutes. */
export const REVIEW_RUN_MAX_MINUTES = 120;

/** What a review run's metadata holds under `REVIEW_RUN_METADATA_KEY`. */
export interface ReviewRunDeclaration {
	/** The person who declared it. */
	declaredBy: string;
	/** The one testing profile its reads are served from. */
	profile: string;
	/** When it ends, ISO 8601; a read after it is refused and the run-session reaper closes it. */
	expiresAt: string;
}

/** The declaration a run's metadata holds, or null where it is no review run or the entry is malformed. */
export function readReviewRun(metadata: unknown): ReviewRunDeclaration | null {
	const m = metadata as Record<string, unknown> | null;
	const raw = m && typeof m === "object" ? m[REVIEW_RUN_METADATA_KEY] : null;
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	if (
		typeof r.declaredBy !== "string" ||
		typeof r.profile !== "string" ||
		typeof r.expiresAt !== "string" ||
		Number.isNaN(Date.parse(r.expiresAt))
	) {
		return null;
	}
	return {
		declaredBy: r.declaredBy,
		profile: r.profile,
		expiresAt: r.expiresAt,
	};
}

/**
 * A project's runner queue as core's one queue read model serves it (REQ-12 BC-19): the per-device
 * depth, every session waiting, the runners online, and whether dispatch is stalled.
 */
export interface QueueStats {
	devices: { deviceId: string | null; queued: number; running: number }[];
	/** Sessions of the project waiting on a runner: `idle` or `queued` (WAITING_SESSION_STATUSES). */
	waiting: number;
	/** Claude-code runners of the project whose device is online. */
	onlineRunners: number;
	/** Work waits and no runner is online: the silent no_worker_online mode, never mere all-busy backpressure. */
	dispatchStalled: boolean;
}

/** Dispatch is stalled when work waits and no runner is online; the one rule core serves and any gate calls. */
export function isDispatchStalled(
	waiting: number,
	onlineRunners: number,
): boolean {
	return waiting > 0 && onlineRunners === 0;
}
