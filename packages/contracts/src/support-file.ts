// A file a member's chat message carries, attached to an item (ISS-1512; owner 2026-12-01, SidCRM room):
// a docx or a pdf posted in a room reached the session as a bare link it could not open, and nothing
// carried it to an issue or feedback, so the room was told it had been received. The head of the
// message names each upload (`files`), and this act has core fetch one with the room's bot credential,
// which the session never holds, and store it as the item's own attachment.

import { z } from "zod";
import { supportThreadIdSchema } from "./support.js";

/** `attach_file`: one upload of a member's message, attached to an issue or feedback the room reaches. */
export const supportAttachFileRequestSchema = z.strictObject({
	message: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[A-Za-z0-9_-]+$/, "a Rocket.Chat message id")
		.describe(
			"the message carrying the upload, as you were handed it (`message`)",
		),
	n: z
		.number()
		.int()
		.min(1)
		.max(16)
		.optional()
		.describe(
			"which of its uploads, 1 to the `files.count` you were handed; 1 when omitted",
		),
	file: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[A-Za-z0-9_-]+$/, "a Rocket.Chat file id")
		.optional()
		.describe(
			"the chat server's id for the upload, the `id` its head names, in place of `n`; any type, a picture included",
		),
	picture: z
		.number()
		.int()
		.min(1)
		.max(16)
		.optional()
		.describe(
			"which of its pictures, 1 to the picture `count` you were handed, in place of `n`",
		),
	// ISS-1361: the room-ambiguous refusal tells the session to name the thread it was handed
	thread: supportThreadIdSchema
		.optional()
		.describe("the thread the message is in, where your room is ambiguous"),
	attachTo: z
		.string()
		.min(1)
		.max(64)
		.describe(
			"the item to attach it to: an issue key (ISS-12) or a feedback key (FB-34) of a project your room reaches",
		),
	project: z
		.string()
		.min(1)
		.max(100)
		.optional()
		.describe("the project's slug, where the key alone does not name it"),
});
export type SupportAttachFileRequest = z.infer<
	typeof supportAttachFileRequestSchema
>;

export const SUPPORT_ATTACH_FILE_SHAPE =
	"{ message, n? | file? | picture?, thread?, attachTo: ISS-n | FB-n, project? }";

/** What `file_text` reads of an upload: fetched up to `bytes`, handed back cut to `chars` of text (ISS-1514). */
export const SUPPORT_FILE_TEXT_CAPS = { bytes: 10_000_000, chars: 20_000 } as const;

/** `file_text`: the text of one upload of a member's message, which the session reads before it answers about it. */
export const supportFileTextRequestSchema = z.strictObject({
	message: supportAttachFileRequestSchema.shape.message,
	n: supportAttachFileRequestSchema.shape.n,
	thread: supportAttachFileRequestSchema.shape.thread,
});
export type SupportFileTextRequest = z.infer<typeof supportFileTextRequestSchema>;

export const SUPPORT_FILE_TEXT_SHAPE = "{ message, n?, thread? }";
