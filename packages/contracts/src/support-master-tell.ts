// What a master hands a room's bot, and the case rules the room agent and its master share (ISS-1536,
// REQ-110). A room agent's ask of a master is a case (`cases.ts`, `support-case.ts`): it says in the
// case, waits on the master seat, and the master answers in the case. A master's answer reaches a
// users' room only through a hand-over of facts for the bot, which says it in its own words.

import { z } from "zod";
import { ROOM_IMAGE_CAPS, supportThreadIdSchema } from "./support.js";
import { supportMasterPostAttachmentSchema } from "./support-channel.js";

/**
 * The project knowledge entry (kind rule) that lists the case categories of low impact: a case the
 * list names is decided by the room agent and its master together, any other goes to the technical
 * group as options (ISS-1484, REQ-107 BC-3). Written and grown only from the owner's agreement.
 */
export const SUPPORT_LOW_IMPACT_SLUG = "low-impact-cases";

/**
 * The slug prefix of a precedent: a decision the owner agreed in the technical group, kept as a
 * project knowledge entry (kind rule) with its scope, conditions and decision (ISS-1484, REQ-107 BC-4).
 */
export const SUPPORT_PRECEDENT_PREFIX = "precedent-";

/**
 * A master hands a room's bot plain facts for a thread (ISS-1466): the bot tells the room in its own
 * words and the room's language. The master never speaks in a room its product's people read.
 */
export const supportMasterTellRequestSchema = z
	.strictObject({
		thread: supportThreadIdSchema
			.optional()
			.describe(
				"the thread's first message id, the asker's message; leave it out where `ask` names the owner ask your result is for",
			),
		ask: z
			.uuid()
			.optional()
			.describe(
				"the owner ask your facts answer, by its id: they reach the thread that asked it, so you need not know the thread",
			),
		facts: z
			.string()
			.trim()
			.min(3)
			.max(4000)
			.describe(
				"what is true now, for the bot: what changed, where it runs, what to recheck; never written for the room",
			),
		rid: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.optional()
			.describe("the room, where the thread id alone does not name it"),
		report: z
			.string()
			.trim()
			.min(1)
			.max(120)
			.optional()
			.describe(
				"name it where the facts are a report that answers nobody's request (a release check, the daily review): \"daily review <date>\". A reply the bot makes of it does not answer a person's earlier message in the thread",
			),
		attachments: z
			.array(supportMasterPostAttachmentSchema)
			.min(1)
			.max(ROOM_IMAGE_CAPS.perMessage)
			.optional()
			.describe(
				"Forge uploads (images, a PDF or a zip) on an issue, comment or session the project holds, which you upload first: an attachment is handed to the room agent, not posted in the thread; the agent decides whether and how to show it (ISS-1568), the only way a master's file reaches a room",
			),
	})
	.refine((v) => Boolean(v.thread) !== Boolean(v.ask), {
		message:
			"name where the facts go: `thread` (the asker's thread) or `ask` (an owner ask your result is for), one of the two",
		path: ["thread"],
	});
export type SupportMasterTellRequest = z.infer<
	typeof supportMasterTellRequestSchema
>;

/**
 * Where a master's hand-over stands (ISS-1585). `told` on the answer is true only for `posted`: the
 * room's bot posted in the thread. Every other state says why nothing has been posted, and the turn's
 * outcome is read with `GET /api/projects/:id/support/master-tells/:tellId`.
 *
 * - `queued`: recorded, not handed to a turn yet (a settle window, a back-off, no box, held for the
 *   session's checkout); `reason` says which.
 * - `woken`: handed to the bot's turn, which has not ended.
 * - `posted`: the bot posted in the thread.
 * - `stayed_silent`: the turn ended with no post; `reason` is the bot's own, or `ended_without_post`.
 * - `edited`: the turn posted nothing new and only edited an earlier post of its own; `told` stays false, `messageId` names the edited post, and `reason` says the reader was probably not notified (an edit notifies nobody and keeps the post's old time). New facts are a new post.
 * - `not_recorded`: the hand-over predates the turn-end record; nothing says whether the bot posted, and a later reply in the thread is not read as one.
 * - `failed`: nothing was posted because of a refusal (`refusal` names it) or because the hand-over was dropped.
 */
export const SUPPORT_TELL_STATES = [
	"queued",
	"woken",
	"posted",
	"stayed_silent",
	"edited",
	"not_recorded",
	"failed",
] as const;
export type SupportTellState = (typeof SUPPORT_TELL_STATES)[number];

/** What a master's hand-over became: the answer of `master-tells` and of its outcome route. */
export interface SupportTellOutcome {
	/** The hand-over's id: the route `outcome` reads. */
	tellId: string;
	state: SupportTellState;
	/** True only where `state` is `posted`. */
	told: boolean;
	rid: string;
	thread: string;
	/** Why the state stands where it does, for every state but `posted`. */
	reason?: string;
	/** The refusal's code, where `state` is `failed` for one. */
	refusal?: string;
	/** The chat message the bot posted, where the record holds one. */
	messageId?: string;
	/** The route that reads this hand-over's outcome. */
	outcome: string;
}
