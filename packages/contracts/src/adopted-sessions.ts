import { z } from "zod";
import {
	type MasterPaneDialog,
	masterDialogRequestSchema,
	masterPaneFactsSchema,
} from "./master-standing.js";

/** What an adopted session is doing; `released` is told once, when `session release` lets it go. */
export const ADOPTED_SESSION_STATES = [
	"alive",
	"waiting_prompt",
	"stuck",
	"gone",
	"released",
] as const;
export type AdoptedSessionState = (typeof ADOPTED_SESSION_STATES)[number];

export const ADOPTED_SESSIONS_MAX = 32;
const AGE_MS_MAX = 100 * 365 * 24 * 60 * 60 * 1000;

const text = (max: number) => z.string().trim().min(1).max(max);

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
	})
	.refine((s) => (s.state === "stuck") === (s.dialog !== null), {
		message: "a dialog is named exactly where the state is stuck",
		path: ["dialog"],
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
export const ADOPTED_SESSIONS_SHAPE = `{ sessions: [{ name, folder, role, socket, target, attachCommand: string, state: ${ADOPTED_SESSION_STATES.join(" | ")}, dialog: { text, source: "pane" | "hooks" } | null (set exactly where stuck), pane: master pane facts | null, lastActivityAgoMs: integer ms | null }] (1-${ADOPTED_SESSIONS_MAX}, one per name) }`;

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
}

export interface AdoptedSessionsList {
	sessions: AdoptedSession[];
}
