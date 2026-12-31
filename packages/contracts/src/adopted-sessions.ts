import { z } from "zod";
import {
	type MasterPaneDialog,
	masterDialogRequestSchema,
	masterPaneFactsSchema,
} from "./master-standing.js";
import { type SessionStopKind, sessionStopSchema } from "./session-stops.js";

/** What an adopted session is doing; `released` is told once, when `session release` lets it go. */
export const ADOPTED_SESSION_STATES = [
	"alive",
	"waiting_prompt",
	"stuck",
	"stalled",
	"gone",
	"released",
] as const;
export type AdoptedSessionState = (typeof ADOPTED_SESSION_STATES)[number];

export const ADOPTED_SESSIONS_MAX = 32;
const AGE_MS_MAX = 100 * 365 * 24 * 60 * 60 * 1000;

const text = (max: number) => z.string().trim().min(1).max(max);
const unixMs = z.number().int().min(0).max(8_640_000_000_000_000);

/** `watch` is never typed into, restarted or ended; `managed` is the opt-in above it. */
export const ADOPTED_SESSION_LEVELS = ["watch", "managed"] as const;
export type AdoptedSessionLevel = (typeof ADOPTED_SESSION_LEVELS)[number];

/** What the box did to a managed session. */
export const ADOPTED_ACTS = ["restarted", "restart_failed", "answered"] as const;
export type AdoptedAct = (typeof ADOPTED_ACTS)[number];

export const adoptedSessionReportSchema = z
	.strictObject({
		name: text(64),
		folder: text(1000),
		role: text(64),
		socket: text(300),
		target: text(200),
		attachCommand: text(600),
		state: z.enum(ADOPTED_SESSION_STATES),
		dialog: masterDialogRequestSchema.shape.dialog,
		pane: masterPaneFactsSchema.nullable(),
		lastActivityAgoMs: z.number().int().min(0).max(AGE_MS_MAX).nullable(),
		level: z.enum(ADOPTED_SESSION_LEVELS).optional(),
		/** The slug of the project whose seats are told of this session's stops. */
		holder: text(100).nullable().optional(),
		alertAfterMs: z.number().int().min(0).max(AGE_MS_MAX).nullable().optional(),
		stop: sessionStopSchema.nullable().optional(),
		episodes: z
			.array(
				z.strictObject({
					...sessionStopSchema.shape,
					firstSeenAt: unixMs,
					clearedAt: unixMs.nullable(),
				}),
			)
			.max(32)
			.optional(),
		acts: z
			.array(
				z.strictObject({ act: z.enum(ADOPTED_ACTS), at: unixMs, detail: text(600) }),
			)
			.max(32)
			.optional(),
	})
	.refine((s) => (s.state === "stuck") === (s.dialog !== null), {
		message: "a dialog is named exactly where the state is stuck",
		path: ["dialog"],
	})
	.refine((s) => s.state !== "stalled" || Boolean(s.stop), {
		message: "a stalled session names what stopped it",
		path: ["stop"],
	})
	.refine((s) => s.level !== "managed" || Boolean(s.holder), {
		message: "a managed session names its holder",
		path: ["holder"],
	});
export type AdoptedSessionReport = z.infer<typeof adoptedSessionReportSchema>;

export const adoptedSessionsRequestSchema = z.strictObject({
	sessions: z
		.array(adoptedSessionReportSchema)
		.min(1)
		.max(ADOPTED_SESSIONS_MAX)
		.refine((all) => new Set(all.map((s) => s.name)).size === all.length, {
			message: "each session is named once",
		}),
});
export const ADOPTED_SESSIONS_SHAPE = `{ sessions: [{ name, folder, role, socket, target, attachCommand: string, state: ${ADOPTED_SESSION_STATES.join(" | ")}, dialog: { text, source: "pane" | "hooks" } | null (set exactly where stuck), pane: master pane facts | null, lastActivityAgoMs: integer ms | null, level?: ${ADOPTED_SESSION_LEVELS.join(" | ")}, holder?: project slug (required where managed), alertAfterMs?, stop?: { kind, text, options } (required where stalled), episodes?: [{ kind, text, options, firstSeenAt, clearedAt }], acts?: [{ act, at, detail }] }] (1-${ADOPTED_SESSIONS_MAX}, one per name) }`;

export interface AdoptedSessionsResponse {
	recorded: number;
	released: string[];
}

export interface AdoptedSession {
	name: string;
	box: { id: string; name: string };
	folder: string;
	role: string;
	state: Exclude<AdoptedSessionState, "released">;
	dialog: MasterPaneDialog | null;
	lastActivityAt: string | null;
	attachCommand: string;
	adoptedAt: string;
	reportedAt: string;
	goneAt: string | null;
	level: AdoptedSessionLevel;
	holder: string | null;
	/** The newest first: each dialog or stall seen open and each act the box took. */
	history: AdoptedSessionEvent[];
}

export interface AdoptedSessionEvent {
	record: "stop" | AdoptedAct;
	kind: SessionStopKind | null;
	text: string;
	firstSeenAt: string;
	clearedAt: string | null;
	caseId: string | null;
	alertError: string | null;
}

export interface AdoptedSessionsList {
	sessions: AdoptedSession[];
}
