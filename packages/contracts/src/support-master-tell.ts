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
export const supportMasterTellRequestSchema = z.strictObject({
	thread: supportThreadIdSchema.describe(
		"the thread's first message id, the asker's message",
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
	attachments: z
		.array(supportMasterPostAttachmentSchema)
		.min(1)
		.max(ROOM_IMAGE_CAPS.perMessage)
		.optional()
		.describe(
			"Forge uploads (images, a PDF or a zip) on an issue, comment or session the project holds: the room's agent posts them in the thread (ISS-1568), the only way a master's file reaches a room",
		),
});
export type SupportMasterTellRequest = z.infer<
	typeof supportMasterTellRequestSchema
>;
