// A room agent keeps what it learns (ISS-1485, REQ-107 BC-5; owner ruling 2026-11-28: the agent keeps
// case summaries and agreed precedents, retrieved when relevant each turn). A summary is a project
// knowledge entry the agent writes as a fact, with where it applies and the case it came from, and
// core hands the relevant ones into a later turn; it never answers for the agent. A precedent is the
// owner's alone (`SUPPORT_PRECEDENT_PREFIX`, `rule.write`): a summary's slug is always `case-<topic>`,
// so the act cannot write one.

import { z } from "zod";
import {
	KNOWLEDGE_RECHECK_WHEN_MAX,
	KNOWLEDGE_SCOPE_MAX,
} from "./knowledge.js";
import { supportProjectSlugSchema, supportThreadIdSchema } from "./support.js";

/** The slug prefix of a kept summary: `case-<topic>`, a project knowledge entry (kind guide). */
export const SUPPORT_KEPT_PREFIX = "case-";

/** The most kept summaries a turn is handed, and the characters its note may hold in all. */
export const SUPPORT_KEPT_NOTE_MAX_ENTRIES = 3;
export const SUPPORT_KEPT_NOTE_MAX_CHARS = 3000;

/**
 * What makes a summary reusable (ISS-1535, validate before remembering): a person confirmed the
 * result in the thread, or a live read showed it. Core writes this mark as the body's last line only
 * where the claim holds; the agent's own text never carries it (`learned` is refused one).
 */
export const SUPPORT_REUSABLE_MARK = "[reusable:";
export const SUPPORT_CONFIRMED_BY = ["person", "live_read"] as const;

/** The mark line a confirmed summary ends with, naming who confirmed it, on what and when. */
export function reusableMarkLine(
	by: (typeof SUPPORT_CONFIRMED_BY)[number],
	evidence: string,
	day: string,
): string {
	return `${SUPPORT_REUSABLE_MARK} confirmed by ${by === "person" ? "the person" : "a live read"} (${evidence}), ${day}]`;
}

/**
 * Why a keep request's confirmation cannot stand, by name, or null where it is whole: the pair is sent
 * together, and `learned` never carries core's own mark. Read by the keep act, which refuses it.
 */
export function keepConfirmationFault(v: {
	learned: string;
	confirmedBy?: string | undefined;
	confirmation?: string | undefined;
}): { path: string; detail: string } | null {
	if (v.confirmedBy && !v.confirmation) {
		return {
			path: "/confirmation",
			detail:
				"confirmedBy names its confirmation: their confirming message id, or what the live read showed",
		};
	}
	if (v.confirmation && !v.confirmedBy) {
		return {
			path: "/confirmedBy",
			detail:
				"confirmation says what confirmed it: send confirmedBy person or live_read",
		};
	}
	if (v.learned.includes(SUPPORT_REUSABLE_MARK)) {
		return {
			path: "/learned",
			detail: `${SUPPORT_REUSABLE_MARK} is core's mark of a confirmed summary: leave it out and send confirmedBy with its confirmation`,
		};
	}
	return null;
}

/** Whether a kept summary's body carries core's mark: reusable, not a lead. */
export const isReusableSummary = (body: string): boolean =>
	body.split("\n").some((l) => l.startsWith(SUPPORT_REUSABLE_MARK));

/** What a summary is about: the project, a recurring technical problem, or a user. */
export const SUPPORT_KEEP_ABOUT = ["project", "problem", "user"] as const;

/** `keep`: one summary of what the agent learned, written as the room agent's own fact. */
export const supportKeepRequestSchema = z.strictObject({
	thread: supportThreadIdSchema.describe(
		"the case's thread: it is the summary's source",
	),
	project: supportProjectSlugSchema.optional(),
	topic: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.regex(
			/^[a-z0-9][a-z0-9-]*$/,
			"a kebab-case topic, e.g. export-size-column",
		)
		.describe(
			"what it is about, kebab-case: kept as `case-<topic>`, and an existing one is rewritten",
		),
	concerns: z.enum(SUPPORT_KEEP_ABOUT),
	title: z.string().trim().min(1).max(200).describe("the summary in a line"),
	learned: z
		.string()
		.trim()
		.min(1)
		.max(1200)
		.describe(
			"what you learned and what settled it, as a fact: the problem, the cause, what fixed it or who decided; never a person's secret",
		),
	scope: z
		.string()
		.trim()
		.min(1)
		.max(KNOWLEDGE_SCOPE_MAX)
		.describe("where it applies: which sites, users or cases"),
	recheckWhen: z
		.string()
		.trim()
		.min(1)
		.max(KNOWLEDGE_RECHECK_WHEN_MAX)
		.describe("the change that means it needs checking again"),
	confirmedBy: z
		.enum(SUPPORT_CONFIRMED_BY)
		.optional()
		.describe(
			"person: they confirmed the result in this thread; live_read: a read this turn showed it. Without it the summary is a lead, never handed as an answer",
		),
	confirmation: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe(
			"with person, the id of their confirming message; with live_read, what the read showed",
		),
});
export type SupportKeepRequest = z.infer<typeof supportKeepRequestSchema>;
