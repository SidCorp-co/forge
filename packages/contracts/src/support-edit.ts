// A room agent edits its own earlier post (ISS-1535, REQ-111; owner 2026-12-03: a correction of its
// own post edits that post and is never a new one). The edit replaces the words of a reply the
// agent posted in this group; it is the agent's own act, taught by its card, and core refuses
// nothing about WHEN: the posting budget and the decisions an ask holds are facts the turn shows and
// the replay counts (`support/reply-metrics.ts`), never a limit the door holds.

import { z } from "zod";
import { supportThreadIdSchema } from "./support.js";

/** `edit`: replace the words of a reply of your own in a thread of your group. */
export const supportEditRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	message: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[A-Za-z0-9_-]+$/, "a Rocket.Chat message id")
		.describe(
			"your own earlier post to correct, as support.reply answered it (`messageId`); it must be in `thread`",
		),
	text: z
		.string()
		.trim()
		.min(1)
		.max(4000)
		.describe(
			"the whole post as it should now read: it replaces the old words, as a reply is written",
		),
});
export type SupportEditRequest = z.infer<typeof supportEditRequestSchema>;

export const SUPPORT_EDIT_SHAPE = "{ thread, message, text }";

/** The facts a turn shows of posting (ISS-1535): one post per thread per this many minutes, unless the person wrote again. */
export const SUPPORT_POST_BUDGET_MINUTES = 15;
/** An ask to a person holds at most this many decisions, each with its options and a recommendation. */
export const SUPPORT_ASK_DECISIONS_MAX = 3;
