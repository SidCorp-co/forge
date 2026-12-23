// What a run's row calls its work (ISS-2094 criteria 16 and 17): words, never a string of issue keys.
// The name its master declared it with comes first. A run given none is named by its first issue, or by
// the issue that one was folded into or is carried under, with how many more it carries; a run over no
// issue says what it is.

import type { Said } from "./said.js";
import type { StewardAct } from "./steward.js";

/** One issue a run carries: its own title, and the issue its work was folded into or is carried under. */
export interface RunWorkIssue {
	key: string;
	title: string;
	parent: { key: string; title: string } | null;
}

/** A run's work as one line: the title drawn, the issue holding it, and how many more issues share the run. */
export interface RunWorkName {
	key: string;
	title: string;
	more: number;
}

const wordsOf = (title: string | null | undefined): string | null =>
	title?.trim() || null;

/** The run's name from the issues it carries; null where no issue of it holds a title, so the caller says what the run is. */
export function runWorkName(
	work: readonly RunWorkIssue[] | null | undefined,
): RunWorkName | null {
	for (const issue of work ?? []) {
		const more = (work?.length ?? 1) - 1;
		for (const named of [issue.parent, issue]) {
			const title = wordsOf(named?.title);
			if (named && title) return { key: named.key, title, more };
		}
	}
	return null;
}

/** The longest name a run may be declared with, in characters: one line of its row. */
export const RUN_NAME_MAX = 80;

const KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

/**
 * Why `name` cannot name a run, or null: it holds no words, it runs past a row's line, or it is issue
 * keys alone: every part between pluses, commas and spaces is a key, a box's `+N more` tail included.
 */
export function runNameFault(name: string): "empty" | "too_long" | "only_keys" | null {
	const said = name.trim();
	if (!said) return "empty";
	if ([...said].length > RUN_NAME_MAX) return "too_long";
	const parts = said
		.replace(/\+\d+ more$/, "")
		.split(/[+,\s]+/)
		.filter(Boolean);
	return parts.every((part) => KEY.test(part)) ? "only_keys" : null;
}

/** What a steward run is, by the first act it was opened for: the triage, the look at what a release did, or its other checks. */
export function stewardRunTitle(acts: readonly string[]): Said {
	const act = acts[0] as StewardAct | undefined;
	if (act === "triage_draft") return { key: "runs.title.triage" };
	if (act === "release_followthrough") return { key: "runs.title.releaseCheck" };
	return { key: "runs.title.steward" };
}
