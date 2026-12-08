// A room agent's case acts (ISS-1536 phase 2, REQ-110): the room agent says in, reads and waits on a
// case, the one conversation a need is talked through inside Forge with the project's master, the
// owner and another project's master. The agent always speaks as the room agent; the case's own
// guards (`cases/rules.ts`) name what a seat may not do. Nothing of a case is mirrored into the chat.

import { z } from "zod";
import { CASE_LIMITS, caseSeatSchema } from "./cases.js";
import { supportProjectSlugSchema, supportThreadIdSchema } from "./support.js";

const caseIdSchema = z
	.uuid()
	.describe("the case, by the id case_say answered or case_read listed");

const optionSchema = z.strictObject({
	label: z.string().trim().min(1).max(200),
	detail: z.string().trim().min(1).max(1_000).optional(),
});

/**
 * `case_say`: one message in a case, as the room agent. With `case` it is said in that case; with
 * `title` and no `case` it opens a new one, the project's master and the asker seated. `waitOn` hands
 * the case to a seat in the same message, and `resolve` ends it with the outcome the room is told.
 */
export const supportCaseSayRequestSchema = z.strictObject({
	project: supportProjectSlugSchema.optional(),
	thread: supportThreadIdSchema
		.optional()
		.describe(
			"the room thread the need arose in: the message is recorded on it as your hand-on, and the master that answers hands facts back to it",
		),
	case: caseIdSchema.optional(),
	title: z
		.string()
		.trim()
		.min(3)
		.max(CASE_LIMITS.titleMax)
		.optional()
		.describe("opens a new case: the need in a line; leave `case` out"),
	body: z.string().trim().min(1).max(CASE_LIMITS.bodyMax),
	waitOn: caseSeatSchema
		.optional()
		.describe("the seat the case now waits on, e.g. { role: master }"),
	options: z
		.array(optionSchema)
		.min(CASE_LIMITS.optionsMin)
		.max(CASE_LIMITS.optionsMax)
		.optional()
		.describe("with waitOn the owner: the choices, each a label"),
	recommendation: z
		.string()
		.trim()
		.min(1)
		.max(1_000)
		.optional()
		.describe("with waitOn the owner: the one you recommend"),
	followUpAt: z.iso
		.datetime()
		.optional()
		.describe("when whoever holds the case looks again"),
	resolve: z
		.strictObject({
			outcome: z.string().trim().min(1).max(CASE_LIMITS.outcomeMax),
		})
		.optional()
		.describe(
			"ends the case: the outcome, in a sentence you can give the person",
		),
});
export type SupportCaseSayRequest = z.infer<typeof supportCaseSayRequestSchema>;

/** `case_read`: one case with its seats and log, or, naming none, the project's cases waiting on you. */
export const supportCaseReadRequestSchema = z.strictObject({
	project: supportProjectSlugSchema.optional(),
	case: caseIdSchema.optional(),
	after: z
		.number()
		.int()
		.min(0)
		.optional()
		.describe("only the messages past this sequence number"),
});
export type SupportCaseReadRequest = z.infer<
	typeof supportCaseReadRequestSchema
>;

/** `case_wait`: holds until another seat says something past `after`, or the bound passes. */
export const supportCaseWaitRequestSchema = z.strictObject({
	project: supportProjectSlugSchema.optional(),
	case: caseIdSchema,
	after: z
		.number()
		.int()
		.min(0)
		.describe(
			"the last message number you have read; the wait ends on one past it",
		),
});
export type SupportCaseWaitRequest = z.infer<
	typeof supportCaseWaitRequestSchema
>;

/** How long `case_wait` holds before it answers that nothing came, in seconds. */
export const SUPPORT_CASE_WAIT_SECONDS = 30;

/**
 * `master_ask` (ISS-1678, REQ-121): a room session asks one project's master for a fact, directly.
 * No case and no issue is opened for a read: the question is recorded on the thread it arose in and
 * the master woken; the master answers with `master-tells` naming that thread, and the answer reaches
 * the session as the next turn of the thread, which it then says to the person once.
 */
export const supportMasterAskRequestSchema = z.strictObject({
	project: supportProjectSlugSchema.describe(
		"the project whose master holds the fact, by slug: one this room's session serves",
	),
	thread: supportThreadIdSchema.describe(
		"the room thread the person asked in: the master's answer is handed back to it",
	),
	question: z
		.string()
		.trim()
		.min(3)
		.max(1500)
		.describe("the fact you need, in a line or two, as one question"),
});
export type SupportMasterAskRequest = z.infer<
	typeof supportMasterAskRequestSchema
>;
