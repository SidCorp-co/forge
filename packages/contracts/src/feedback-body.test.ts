// ISS-2168 (ISS-2289 c23): a feedback body over its limit was refused in the validator's words
// ("Too big: expected string to have <=20000 characters"); it is refused on its field with a plain
// sentence naming the limit, as the title is, on both feedback doors.

import { describe, expect, it } from "vitest";
import { createFeedbackRequestSchema, FEEDBACK_LIMITS } from "./feedback.js";
import { forgeFeedbackRequestSchema } from "./forge-feedback.js";

const over = "x".repeat(FEEDBACK_LIMITS.body + 1);

describe("a feedback body over its limit is refused in plain words (ISS-2168)", () => {
	it.each([
		["POST /api/projects/:id/feedback", createFeedbackRequestSchema, { requirement: "REQ-1" }],
		["POST /api/forge/feedback", forgeFeedbackRequestSchema, { whereSeen: "tool forge_find" }],
	] as const)("%s names the field and the limit", (_door, schema, rest) => {
		const r = schema.safeParse({ kind: "bug", title: "a title", body: over, ...rest });
		expect(r.success).toBe(false);
		const issue = r.error?.issues.find((i) => i.path[0] === "body");
		expect(issue?.message).toBe(
			`What happened is longer than ${FEEDBACK_LIMITS.body} characters: shorten it to ${FEEDBACK_LIMITS.body} or fewer, or attach the rest as a file.`,
		);
	});

	it("a body at the limit stands", () => {
		const atLimit = "x".repeat(FEEDBACK_LIMITS.body);
		const r = forgeFeedbackRequestSchema.safeParse({
			kind: "bug",
			title: "a title",
			body: atLimit,
			whereSeen: "tool forge_find",
		});
		expect(r.success).toBe(true);
	});
});
