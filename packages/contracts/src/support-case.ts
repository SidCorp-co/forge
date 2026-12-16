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
	ownerMessage: z
		.string()
		.trim()
		.min(1)
		.max(128)
		.optional()
		.describe(
			"with case, where it waits on the owner and he already answered in its thread: the id of his own message, so a waitOn another seat or a resolve takes it off his seat",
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

/**
 * `work_order` (ISS-1785, REQ-128 BC-1/BC-2): a room agent orders work of its project's hands, the
 * pane or the pipeline, where a `master_ask` carries only a fact. The order cites the member's message
 * that asked for it, is kept in a ledger until the work is settled, and its result reaches the thread
 * as the agent's next turn. Filed only where the room's binding delegates `fix_and_land`.
 */
export const supportWorkOrderRequestSchema = z.strictObject({
	project: supportProjectSlugSchema.describe(
		"the project whose hands do the work, by slug: this room's own project, which its session serves",
	),
	thread: supportThreadIdSchema.describe(
		"the room thread the member asked in: the result is handed back to it as your next turn",
	),
	message: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[A-Za-z0-9_-]+$/, "a Rocket.Chat message id")
		.describe(
			"the member's message that asked for the work, as you were handed it: the order is kept against it, so a replacement session resumes it from there",
		),
	work: z
		.string()
		.trim()
		.min(10)
		.max(3000)
		.describe(
			"the outcome wanted, in plain words, and where it must reach (a build and push, nothing past dev); never a password or key",
		),
	issue: z
		.string()
		.trim()
		.regex(/^ISS-\d+$/, "an issue key such as ISS-12")
		.optional()
		.describe(
			"the issue the work is, where one exists: the order is written on it beside the delegation",
		),
});
export type SupportWorkOrderRequest = z.infer<
	typeof supportWorkOrderRequestSchema
>;

/** What a pane or the pipeline says of an order it holds: a progress note, which renews its lease. */
export const supportWorkOrderCheckpointSchema = z.strictObject({
	note: z
		.string()
		.trim()
		.min(3)
		.max(2000)
		.describe(
			"where the work stands and what is left, so a replacement resumes from it",
		),
});
export type SupportWorkOrderCheckpoint = z.infer<
	typeof supportWorkOrderCheckpointSchema
>;

/**
 * The record of an owner's ask an agent took in a room or a DM (REQ-130 BC-4): who asked, what, who
 * carries it, and when it falls due, written the moment it is taken so the owner's evening summary
 * holds it and an ask nobody answered by its due shows there.
 */
export const supportOwnerAskFileSchema = z.strictObject({
	askedBy: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe("who asked, as the room or the DM names them"),
	source: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.optional()
		.describe("where it was said: the room and thread, or the DM"),
	what: z
		.string()
		.trim()
		.min(3)
		.max(2000)
		.describe("what was asked, in your words, so the summary reads it alone"),
	carriedBy: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe("who carries it: the agent or role that took it"),
	dueAt: z
		.iso.datetime({ offset: true })
		.describe("when you will have answered or finished it, ISO 8601, in the future"),
	waitsOn: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.optional()
		.describe("what it waits on, where it waits: a person, an issue, a release"),
	issueId: z
		.uuid()
		.optional()
		.describe("the issue that carries the work, where one does"),
});
export type SupportOwnerAskFile = z.infer<typeof supportOwnerAskFileSchema>;

/** What an agent says on an ask it carries: any word restarts its past-due clock; done or dropped settles it. */
export const supportOwnerAskUpdateSchema = z.strictObject({
	status: z
		.enum(["open", "done", "dropped"])
		.optional()
		.describe("done: the owner has what he asked; dropped: it will not be done, with why in note"),
	note: z
		.string()
		.trim()
		.min(1)
		.max(2000)
		.optional()
		.describe("the last word on it, in your words"),
	waitsOn: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.nullable()
		.optional()
		.describe("what it waits on now; null where it waits on nothing"),
	dueAt: z.iso
		.datetime({ offset: true })
		.optional()
		.describe("a new due, in the future"),
	issueId: z.uuid().nullable().optional(),
});
export type SupportOwnerAskUpdate = z.infer<typeof supportOwnerAskUpdateSchema>;

/** The result of an order: what the room agent is handed as its next turn, and how the order ends. */
export const supportWorkOrderResultSchema = z.strictObject({
	status: z
		.enum(["done", "failed", "declined"])
		.describe(
			"done: the work is in and where it was asked to reach; failed: it could not be done, with why; declined: it will not be done, with why",
		),
	facts: z
		.string()
		.trim()
		.min(3)
		.max(4000)
		.describe(
			"what is true now, for the room agent: what changed, where it runs, what to recheck; never written for the room",
		),
});
export type SupportWorkOrderResult = z.infer<
	typeof supportWorkOrderResultSchema
>;
