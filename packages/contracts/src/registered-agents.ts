// An agent session a box runs that is not Claude Code (ISS-2414, REQ-172), such as a Codex
// conversation a wrapper script resumes per call: registered once by its owner on the box, kept
// current by the box reading the session's own files, and read by the project's members and agents.

import { z } from "zod";

/** `stale`: a turn started and its transcript has not moved for the registration's set time. */
export const REGISTERED_AGENT_STATES = [
	"idle",
	"working",
	"failed",
	"stale",
	"gone",
] as const;
export type RegisteredAgentState = (typeof REGISTERED_AGENT_STATES)[number];

/** The states its manager is told of, once per fall. */
export const REGISTERED_AGENT_DOWN_STATES = ["stale", "gone"] as const;

/** The programs a box knows how to read; Claude Code is adopted, not registered. */
export const REGISTERED_AGENT_PROGRAMS = ["codex"] as const;
export type RegisteredAgentProgram = (typeof REGISTERED_AGENT_PROGRAMS)[number];

/** Whom it serves: the project's master, or its owner (a person). */
export const REGISTERED_AGENT_MANAGERS = ["master", "owner"] as const;
export type RegisteredAgentManager = (typeof REGISTERED_AGENT_MANAGERS)[number];

export const REGISTERED_AGENTS_MAX = 32;
export const REGISTERED_AGENT_SUMMARY_MAX = 200;

const text = (max: number) => z.string().trim().min(1).max(max);
const unixMs = z.number().int().min(0).max(8_640_000_000_000_000);
const oneLine = (max: number) =>
	text(max).refine((s) => !/[\r\n]/.test(s), {
		message: "one line: a line break is never recorded",
	});
const path = text(1000).refine((p) => p.startsWith("/"), {
	message: "an absolute path on the box",
});

export const registeredAgentReportSchema = z
	.strictObject({
		name: z
			.string()
			.regex(
				/^[a-z0-9][a-z0-9_-]{0,63}$/,
				"lower-case letters, digits, - and _, at most 64",
			),
		project: text(100),
		manager: z.enum(REGISTERED_AGENT_MANAGERS),
		program: z.enum(REGISTERED_AGENT_PROGRAMS),
		sessionIdFile: path,
		sessionId: text(200).nullable(),
		transcript: path.nullable(),
		callerLog: path.nullable(),
		state: z.enum(REGISTERED_AGENT_STATES),
		reason: oneLine(300).nullable(),
		lastTurn: z
			.strictObject({
				at: unixMs,
				by: oneLine(100).nullable(),
				summary: oneLine(REGISTERED_AGENT_SUMMARY_MAX).nullable(),
			})
			.nullable(),
	})
	.refine(
		(a) =>
			(a.state === "idle" || a.state === "working") === (a.reason === null),
		{
			message:
				"a failed, stale or gone session names its reason, and no other does",
			path: ["reason"],
		},
	);
export type RegisteredAgentReport = z.infer<typeof registeredAgentReportSchema>;

export const registeredAgentsRequestSchema = z.strictObject({
	agents: z
		.array(registeredAgentReportSchema)
		.min(1)
		.max(REGISTERED_AGENTS_MAX)
		.refine((all) => new Set(all.map((a) => a.name)).size === all.length, {
			message: "each session is named once",
		}),
});
export const REGISTERED_AGENTS_SHAPE = `{ agents: [{ name: lower-case slug, project: project slug, manager: ${REGISTERED_AGENT_MANAGERS.join(" | ")}, program: ${REGISTERED_AGENT_PROGRAMS.join(" | ")}, sessionIdFile: absolute path, sessionId: string | null, transcript: absolute path | null, callerLog: absolute path | null, state: ${REGISTERED_AGENT_STATES.join(" | ")}, reason: one line | null (set exactly where failed, stale or gone), lastTurn: { at: unix ms, by: one line | null, summary: one line <= ${REGISTERED_AGENT_SUMMARY_MAX} | null } | null }] (1-${REGISTERED_AGENTS_MAX}, one per name) }`;

export interface RegisteredAgentsResponse {
	recorded: number;
}

export interface RegisteredAgent {
	name: string;
	project: { id: string; slug: string };
	box: { id: string; name: string };
	manager: RegisteredAgentManager;
	program: RegisteredAgentProgram;
	sessionIdFile: string;
	sessionId: string | null;
	transcript: string | null;
	callerLog: string | null;
	state: RegisteredAgentState;
	reason: string | null;
	lastTurn: { at: string; by: string | null; summary: string | null } | null;
	registeredAt: string;
	reportedAt: string;
	/** When its manager was told of the current fall, once; null while it is up. */
	managerToldAt: string | null;
	/** Why its manager could not be told, where the telling failed. */
	managerTellError: string | null;
}

export interface RegisteredAgentsList {
	agents: RegisteredAgent[];
}

export const registeredAgentsQuerySchema = z.strictObject({
	name: z.string().trim().min(1).max(64).optional(),
});
