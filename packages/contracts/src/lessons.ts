// One declaration of the lessons vocabulary (REQ-50, docs/proposals/lessons.md): core's table CHECKs
// and the agents' REST doors import the sources, scopes, statuses, limits, refusal codes and request
// schemas from here. Lessons are internal to Forge (REQ-50 BC-9): agents and core read them, and no
// screen shows one to a person, so nothing here is a view for one.

import { z } from "zod";
import { PERMISSION_REFUSAL_CODES } from "./permissions.js";
import type { RefusalStatuses } from "./refusal.js";

/** Where a correction was said (BC-1). */
export const CORRECTION_SOURCES = [
	"mockup_returned",
	"mockup_accepted",
	"suggestion_rejected",
	"design_returned",
	"revision_returned",
	"verdict_failed",
	"chat",
	"room",
	"feedback_triaged",
	"feedback_declined",
	/** A master's, run's or steward's failed audit of its own output (ISS-1251). */
	"self_audit",
] as const;
export type CorrectionSource = (typeof CORRECTION_SOURCES)[number];

/** The item a correction is about. */
export const CORRECTION_ITEM_KINDS = [
	"mockup",
	"suggestion",
	"workflow",
	"requirement",
	"issue",
	"conversation",
	"feedback",
] as const;
export type CorrectionItemKind = (typeof CORRECTION_ITEM_KINDS)[number];

/** The kinds of output an agent produces, which an `item_kind` lesson is scoped to. */
export const LESSON_ITEM_KINDS = [
	"requirement",
	"workflow",
	"mockup",
	"suggestion",
	"issue",
	"chat",
] as const;
export type LessonItemKind = (typeof LESSON_ITEM_KINDS)[number];

export const LESSON_SCOPE_KINDS = ["project", "area", "item_kind"] as const;
export type LessonScopeKind = (typeof LESSON_SCOPE_KINDS)[number];

/**
 * What a lesson is about, on its record, set by whoever drafts it from its corrections: `app`, the
 * app's own behaviour, which a check in the project's code can catch; `process`, an agent's
 * judgement or a Forge step, which no code in the project's repo can. Its scope says only where it
 * applies, never what it is about.
 */
export const LESSON_ABOUTS = ["app", "process"] as const;
export type LessonAbout = (typeof LESSON_ABOUTS)[number];
export const LESSON_ABOUT_SHAPE = `about: ${LESSON_ABOUTS.join(" | ")} (app: the app's own behaviour, a check in its code can catch; process: an agent's judgement or a Forge step)`;

export const LESSON_STATUSES = [
	"proposed",
	"approved",
	"held",
	"rejected",
	"retired",
] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];

/** What an agent found confusing about a lesson (BC-5). */
export const LESSON_CONFUSION_KINDS = [
	"conflict",
	"contradicts",
	"unclear",
	"wrongly_applied",
] as const;
export type LessonConfusionKind = (typeof LESSON_CONFUSION_KINDS)[number];

/** How the steward settles a confusion. */
export const LESSON_RESOLUTIONS = ["keep", "edit", "retire"] as const;
export type LessonResolution = (typeof LESSON_RESOLUTIONS)[number];

/** The outputs an applied lesson is recorded against (BC-4). */
export const LESSON_OUTPUT_KINDS = [
	"chat_message",
	"steward_run",
	"job",
	"issue",
] as const;
export type LessonOutputKind = (typeof LESSON_OUTPUT_KINDS)[number];

/** Why a lesson was proposed for retirement, on a row written before the steward retired them itself (BC-7). */
export const LESSON_RETIRE_REASONS = ["superseded", "unused"] as const;
export type LessonRetireReason = (typeof LESSON_RETIRE_REASONS)[number];

/** A chat reply is kept as a correction only at or above this classifier confidence. */
export const CHAT_CORRECTION_THRESHOLD = 0.7;
/** Similar corrections a proposal groups at the least (BC-2). */
export const LESSON_PROPOSE_MIN = 2;
/** Linked corrections that make a lesson a check (BC-6). */
export const LESSON_CHECK_AFTER = 3;
/**
 * The signal key of the Forge feedback the lessons pass files for a lesson naming a Forge step
 * (`steward/lessons-checks.ts`): declining or triaging that item corrects nothing (ISS-2096 c32).
 */
export const LESSON_ROUTED_SIGNAL_PREFIX = "lesson-process/";
export const lessonRoutedSignal = (lessonId: string): string =>
	`${LESSON_ROUTED_SIGNAL_PREFIX}${lessonId}`;
export const isLessonRoutedSignal = (key: string | null | undefined): boolean =>
	key?.startsWith(LESSON_ROUTED_SIGNAL_PREFIX) ?? false;
/** Days unused before the steward retires a lesson (BC-7). */
export const LESSON_UNUSED_DAYS = 30;
/** Times applied, never corrected or confused since, after which a lesson holds and is folded into its card (ISS-1251). */
export const LESSON_FOLD_AFTER_APPLIED = 3;

/**
 * What a lesson is about, so the change that moves it retires its text (ISS-1251 §5): a capability
 * card (`card:<id>`), a requirement's behaviour (`REQ-<n> BC-<m>`), or code (`<path>` or
 * `<path>:<symbol>`). A landing that touches the anchor invalidates the lesson; it is kept for its
 * history and served to no agent until the steward re-admits, edits or retires it.
 */
export const LESSON_ANCHOR_RE =
	/^(card:[a-z0-9][a-z0-9._-]{1,119}|REQ-[1-9]\d{0,5} BC-[1-9]\d{0,3}|[A-Za-z0-9_.@-]+(\/[A-Za-z0-9_.@-]+)*\.[a-z]{1,5}(:[A-Za-z_$][\w$.]{0,119})?)$/;
/**
 * How an anchor is written, as every anchor prompt and refusal says it: placeholders only. Round 1's
 * anchor prompt gave `card:support.member` as its example, and the steward anchored ten unrelated
 * lessons there (ISS-1251 c4); a real path here would be copied the same way.
 */
export const LESSON_ANCHOR_SHAPE =
	"anchor: card:<id> (a capability card), REQ-<n> BC-<m> (a requirement's behaviour), or <path> / <path>:<symbol> (code: the file, and the function or constant, the lesson is about)";
export type LessonAnchorKind = "card" | "bc" | "code";

/** The kind of an anchor that matches `LESSON_ANCHOR_RE`. */
export function lessonAnchorKind(anchor: string): LessonAnchorKind {
	if (anchor.startsWith("card:")) return "card";
	if (anchor.startsWith("REQ-")) return "bc";
	return "code";
}
export const lessonAnchorSchema = z
	.string()
	.trim()
	.max(240)
	.regex(LESSON_ANCHOR_RE, LESSON_ANCHOR_SHAPE);
/** How often the steward's lessons pass runs. */
export const LESSONS_PASS_MS = 10 * 60_000;

export const LESSON_LIMITS = {
	sentenceChars: 240,
	reasonChars: 2000,
	sideChars: 400,
	appliedPerOutput: 20,
	correctionsPerLesson: 50,
} as const;

export const lessonKey = (number: number) => `L-${number}`;

/**
 * One lesson as an agent names it: its key (`L-3`), or its slug as the lessons map lists it
 * (`lesson-3`), which is what an agent copies from the map it read (ISS-1251 c10).
 */
const NAMED_LESSON = "(?:L|lesson)-[1-9]\\d*";

/** The line an output ends with when lessons shaped it: `Lessons applied: L-3, L-7`. */
const APPLIED_LINE = new RegExp(
	`^\\s*Lessons applied:\\s*(${NAMED_LESSON}(?:\\s*,\\s*${NAMED_LESSON})*)\\s*\\.?\\s*$`,
	"im",
);

/** The number a lesson's key or slug names. */
const numberOfNamed = (named: string): number => Number(named.trim().replace(/^(?:L|lesson)-/, ""));

/** The lesson numbers an output's `Lessons applied:` line names, in order, once each. */
export function appliedLessonsIn(text: string): number[] {
	const line = APPLIED_LINE.exec(text);
	if (!line?.[1]) return [];
	const numbers = line[1].split(",").map(numberOfNamed);
	return [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))];
}

export const LESSON_REFUSAL_CODES = [
	"LESSON_REFUSED",
	"LESSON_NOT_FOUND",
	"LESSON_DECIDED",
	"LESSON_NOT_APPLICABLE",
	"LESSON_SCOPE_INVALID",
	"LESSON_ABOUT_INVALID",
	"LESSON_CORRECTIONS_INVALID",
	"LESSON_CONFUSION_INVALID",
	"LESSON_CONFUSION_DECIDED",
	"LESSON_APPLICATION_MARKED",
	"LESSON_WINDOW_INVALID",
	"LESSON_ANCHOR_UNKNOWN",
	...PERMISSION_REFUSAL_CODES,
] as const;
export type LessonRefusalCode = (typeof LESSON_REFUSAL_CODES)[number];

/** Codes that answer other than 422; a `_FORBIDDEN` code answers 403 unlisted. */
export const LESSON_REFUSAL_STATUSES = {
	LESSON_NOT_FOUND: 404,
	LESSON_DECIDED: 409,
	LESSON_CONFUSION_DECIDED: 409,
	LESSON_APPLICATION_MARKED: 409,
	// one status for one code: a missing bound and a window longer than allowed are both the query's fault
	LESSON_WINDOW_INVALID: 400,
} as const satisfies RefusalStatuses<LessonRefusalCode>;

const sentence = z.string().trim().min(1).max(LESSON_LIMITS.sentenceChars);
const lessonNumber = z.number().int().min(1);

export const lessonScopeSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("project") }),
	z.strictObject({ kind: z.literal("area"), areaId: z.uuid() }),
	z.strictObject({
		kind: z.literal("item_kind"),
		itemKind: z.enum(LESSON_ITEM_KINDS),
	}),
]);
export type LessonScope = z.infer<typeof lessonScopeSchema>;

/** A proposal the steward makes, grouping the corrections it learns from (BC-2). */
export const proposeLessonRequestSchema = z.strictObject({
	sentence,
	scope: lessonScopeSchema,
	about: z.enum(LESSON_ABOUTS),
	anchor: lessonAnchorSchema,
	corrections: z.array(z.uuid()).min(1).max(LESSON_LIMITS.correctionsPerLesson),
	supersedes: lessonNumber.optional(),
});
export type ProposeLessonRequest = z.infer<typeof proposeLessonRequestSchema>;

/**
 * One applied lesson, as its key (`L-3`), its slug as the lessons map lists it (`lesson-3`) or its
 * number (3): the map teaching the key form while this door took the number alone refused every box
 * call it was given (ISS-601's judge, then forge's three calls to 2026-10-22; ISS-1251), and the map
 * names each lesson by its slug, which an agent copies.
 */
const appliedLesson = z.union([
	lessonNumber,
	z
		.string()
		.regex(
			new RegExp(`^${NAMED_LESSON}$`),
			"a lesson is its key (L-3), its slug as the lessons map lists it (lesson-3) or its number (3)",
		)
		.transform(numberOfNamed),
]);

/** `POST /api/projects/:id/lessons/applied`: the lessons one output applied. */
export const recordAppliedRequestSchema = z.strictObject({
	lessons: z.array(appliedLesson).min(1).max(LESSON_LIMITS.appliedPerOutput),
	output: z.strictObject({
		kind: z.enum(LESSON_OUTPUT_KINDS),
		ref: z.string().trim().min(1).max(200),
	}),
});
export type RecordAppliedRequest = z.infer<typeof recordAppliedRequestSchema>;
export const RECORD_APPLIED_SHAPE =
	"{ lessons: [L-n, lesson-n or n], output: { kind: chat_message | steward_run | job | issue, ref } }";

const side = z.string().trim().min(1).max(LESSON_LIMITS.sideChars);

/** `POST …/lessons/:n/confusions`: an agent stops guessing and reports it to the steward (BC-5). */
export const raiseConfusionRequestSchema = z.strictObject({
	kind: z.enum(LESSON_CONFUSION_KINDS),
	other: z
		.strictObject({
			lesson: lessonNumber.optional(),
			ref: z.string().trim().min(1).max(120).optional(),
		})
		.optional(),
	sides: z.strictObject({ lesson: side, other: side }),
	recommended: z.strictObject({
		resolution: z.enum(LESSON_RESOLUTIONS),
		sentence: sentence.optional(),
	}),
});
export type RaiseConfusionRequest = z.infer<typeof raiseConfusionRequestSchema>;
export const RAISE_CONFUSION_SHAPE =
	"{ kind: conflict | contradicts | unclear | wrongly_applied, other?: { lesson?, ref? }, sides: { lesson, other }, recommended: { resolution: keep | edit | retire, sentence? } } (a wrongly_applied names its output in other.ref)";

/** What raising a confusion answers: the lesson it holds, as it now stands. */
export interface RaiseConfusionResponse {
	lesson: { key: string; status: LessonStatus };
}

/** The outbox events the lessons module reads. */
export interface LessonEventPayloads {
	/** A person's message followed an assistant turn in a project chat (BC-1, chat source). */
	"chat.replied": {
		projectId: string;
		conversationId: string;
		assistantMessageId: string;
		personMessageId: string;
	};
	/**
	 * A member's message followed the bot's reply in a bound room's thread, and was handed to the
	 * room's session, addressed to the bot or to nobody (BC-1, room source). `room` is the room the
	 * thread's route resolved, its project the event's; the writer is the person message's own
	 * chat account.
	 */
	"room.replied": {
		projectId: string;
		conversationId: string;
		assistantMessageId: string;
		personMessageId: string;
		room: { id: string; rid: string };
	};
}

/**
 * `GET …/lessons/learned?since=&until=` (ISS-867): what a window taught, for the daily review to point
 * at. `learned` is each lesson approved in it; `repeats` is each approved lesson whose mistake was
 * made again, a correction said after its approval and linked to it in the window. Slugs and keys,
 * never sentences: an agent reads a sentence from knowledge by its slug.
 */
export const lessonsLearnedQuerySchema = z.strictObject({
	since: z.iso.datetime({ offset: true }),
	until: z.iso.datetime({ offset: true }),
});
export const LESSONS_LEARNED_SHAPE =
	"?since=<ISO datetime>&until=<ISO datetime>, since before until, at most 31 days apart";
export const LESSONS_LEARNED_MAX_DAYS = 31;

export interface LessonsLearnedView {
	since: string;
	until: string;
	learned: Array<{ key: string; slug: string; approvedAt: string }>;
	repeats: Array<{
		key: string;
		slug: string;
		count: number;
		/** The items the repeated mistake was made on, by key (`ISS-12`, `FB-3`). */
		items: string[];
	}>;
}

/**
 * `GET …/lessons/corrections?since=&until=[&source=]` (ISS-867): the corrections said in a window,
 * newest first, so an agent can see that a room, chat or feedback correction was kept before the
 * steward's lessons pass groups it. Read-only; nothing here marks, links or removes a row.
 */
export const lessonsCorrectionsQuerySchema = z.strictObject({
	since: z.iso.datetime({ offset: true }),
	until: z.iso.datetime({ offset: true }),
	source: z.enum(CORRECTION_SOURCES).optional(),
});
export const LESSONS_CORRECTIONS_SHAPE = `?since=<ISO datetime>&until=<ISO datetime>&source=<${CORRECTION_SOURCES.join(" | ")}>?, since before until, at most 31 days apart`;
/** The most rows one read answers; `truncated` says when the window held more. */
export const LESSONS_CORRECTIONS_LIMIT = 200;

export interface LessonsCorrectionsView {
	since: string;
	until: string;
	corrections: Array<{
		id: string;
		source: CorrectionSource;
		item: { kind: CorrectionItemKind; key: string; title: string | null };
		reason: string;
		saidAt: string;
		agency: string;
		/** The Forge user who said it; null for a chat-only room writer. */
		byUserId: string | null;
		/** The classifier's confidence, on a chat or room correction only. */
		score: number | null;
		/** The lesson the steward linked it to, by key, once linked. */
		lesson: string | null;
		/** The steward found it is not a correction. */
		rejected: boolean;
	}>;
	truncated: boolean;
}

export interface CaseLessons {
	handed: { key: string; slug: string; sentence: string; why: string[] }[];
	reuseHits: number;
	applied: string[];
	say: string;
}
