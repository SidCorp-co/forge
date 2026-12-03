// A room agent reads and edits its project's workflow designs with its own acts (ISS-1545, REQ-116
// BC-1 to BC-3): `workflow` reads the designs, or one design with the log of its revisions, and
// `workflow_edit` writes a change to one, with why, in the case that asked for it. Both are the
// workflow revisions the design already keeps, read and written through the design's own service; the
// log is a read over those revisions (who, when, why and what changed, from what to what), never a
// second store. An edit that alters a flow's logic is live in the same write (REQ-116: no propose, no approver; the
// log is the accountability), so the agent calls no propose of its own. A person's or a master's write
// keeps its review, which is the project's approvals.designs, untouched here.

import { z } from "zod";
import { supportProjectSlugSchema, supportThreadIdSchema } from "./support.js";

/** The most characters a workflow edit's why may hold: a line of the log a person reads. */
export const SUPPORT_WORKFLOW_WHY_MAX = 500;

/** `workflow`: the project's workflow designs, or one by its flow with the log of its revisions. */
export const supportWorkflowSchema = z.strictObject({
	project: supportProjectSlugSchema
		.optional()
		.describe(
			"the project to read, by slug, one you follow; your home project when omitted",
		),
	flow: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.optional()
		.describe(
			"the design's flow, such as chat-turn: its document, its state and the log of its revisions; omitted, the project's designs are listed",
		),
});
export type SupportWorkflowRequest = z.infer<
	typeof supportWorkflowSchema
>;

/**
 * `workflow_edit`: the whole design as it should now read, written against the revision read. A change
 * to the flow's logic is approved in the same write; the revision it draws is kept in the log with who
 * wrote it, when, and the `why`.
 */
export const supportWorkflowEditSchema = z.strictObject({
	thread: supportThreadIdSchema.describe(
		"the case the change comes from: the edit is made in it",
	),
	project: supportProjectSlugSchema.optional(),
	flow: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("the design to change, by its flow; read it first with `workflow`"),
	baseRevision: z
		.number()
		.int()
		.min(1)
		.describe(
			"the revision you read: a design that moved since is refused, so you read it again",
		),
	document: z
		.record(z.string(), z.unknown())
		.describe(
			"the whole design as it should now read, the document `workflow` handed you with your change in it",
		),
	why: z
		.string()
		.trim()
		.min(1)
		.max(SUPPORT_WORKFLOW_WHY_MAX)
		.describe(
			"why the design changes, in a line: it is kept in the log beside who and when",
		),
	issue: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe(
			"the issue the revision is drawn under, where the design names none that is still work",
		),
});
export type SupportWorkflowEditRequest = z.infer<
	typeof supportWorkflowEditSchema
>;
