// What a run's row calls its work (ISS-2094 criterion 16): words, never a string of issue keys. A
// run over issues is named by its first issue, or by the issue that one was folded into or is carried
// under, with how many more it carries; a run over none says what it is.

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

/** What a steward run is, by the first act it was opened for: the triage, the look at what a release did, or its other checks. */
export function stewardRunTitle(acts: readonly string[]): Said {
	const act = acts[0] as StewardAct | undefined;
	if (act === "triage_draft") return { key: "runs.title.triage" };
	if (act === "release_followthrough") return { key: "runs.title.releaseCheck" };
	return { key: "runs.title.steward" };
}
