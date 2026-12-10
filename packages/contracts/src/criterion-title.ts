// A criterion's short title (ISS-1131, FB-567 point 3): a row shows it, and its full sentence opens on
// demand. A requirement criterion and an issue criterion each take an optional `title` of at most
// eight words, refused by name over that (CRITERION_TITLE_TOO_LONG); the tables hold the same rule
// (migration 0634). A criterion with no title shows its first clause, cut at a word boundary.

import { z } from "zod";

/** The most words a criterion's title holds. */
export const CRITERION_TITLE_MAX_WORDS = 8;

/** A title's words, as the check constraint splits them: runs of non-space. */
export const titleWords = (title: string): string[] =>
	title.trim().split(/\s+/).filter(Boolean);

/** The wire shape: a trimmed title, `null` to clear it; its word count is refused by name, not here. */
export const criterionTitleSchema = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.nullable()
	.optional();

/** Why `title` cannot be kept, or null: more than eight words. */
export function criterionTitleFault(
	title: string | null | undefined,
): string | null {
	if (title === null || title === undefined) return null;
	const n = titleWords(title).length;
	if (n <= CRITERION_TITLE_MAX_WORDS) return null;
	return `a criterion's title holds at most ${CRITERION_TITLE_MAX_WORDS} words; "${title}" has ${n}. Put the rest in the criterion's sentence, which opens under its title.`;
}

/**
 * A bracket holding a code anchor (a path, `file.ts:symbol`): the sentence's reference for a builder,
 * never a row's face (ISS-1179). A bracket of plain words is the criterion's own and stays.
 */
const CODE_ANCHOR = /\s*\((?=[^)]*(?:\/|\.[a-z]{1,4}:|`))[^)]*\)/g;

/**
 * A sentence up to its first clause end outside any bracket: a colon, semicolon, dash or sentence end.
 * A comma is no clause end (a list's comma cut "No page explains a section, a button" mid-phrase, REQ-43
 * round 3), and nothing inside a bracket is, so a row never ends on an open bracket.
 */
function firstClauseOf(face: string): string {
	let depth = 0;
	for (let i = 0; i < face.length; i++) {
		const ch = face[i];
		if (ch === "(" || ch === "[") depth++;
		else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
		else if (depth === 0 && i > 0 && /\S/.test(face[i - 1] ?? "")) {
			const rest = face.slice(i);
			if (/^(?:[;:]\s|\.\s|\s[–—-]\s)/.test(rest)) return face.slice(0, i);
		}
	}
	return face;
}

/**
 * What a criterion's row shows: its title, else its first clause (up to the first colon, semicolon,
 * dash or sentence end outside a bracket), whole, with any code anchor in brackets left out. A clause
 * wider than the row is cut by the row's CSS ellipsis, never here, so no phrase ends mid-bracket or
 * mid-list. `cut` says whether anything of the sentence was left out, so the row offers the whole
 * sentence on demand.
 */
export function criterionShortTitle(c: {
	title?: string | null | undefined;
	text: string;
}): { short: string; cut: boolean } {
	const whole = c.text.trim().replace(/\s+/g, " ");
	if (c.title) return { short: c.title, cut: c.title !== whole };
	const clause = firstClauseOf(whole.replace(CODE_ANCHOR, ""));
	// a sentence of one clause reads whole, its full stop kept: nothing was left out
	if (clause === whole) return { short: whole, cut: false };
	return { short: clause.replace(/[.,;:]$/, ""), cut: true };
}
