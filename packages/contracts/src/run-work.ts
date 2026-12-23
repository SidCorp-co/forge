// What a run's row is named by: its master's words, else its first issue's or parent's title, never keys (ISS-2094).

import type { Said } from "./said.js";
import type { StewardAct } from "./steward.js";

export interface RunWorkIssue {
	key: string;
	title: string;
	parent: { key: string; title: string } | null;
}

export interface RunWorkName {
	key: string;
	title: string;
	more: number;
}

const wordsOf = (title: string | null | undefined): string | null =>
	title?.trim() || null;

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

export const RUN_NAME_MAX = 80;

const KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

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

export function stewardRunTitle(acts: readonly string[]): Said {
	const act = acts[0] as StewardAct | undefined;
	if (act === "triage_draft") return { key: "runs.title.triage" };
	if (act === "release_followthrough") return { key: "runs.title.releaseCheck" };
	return { key: "runs.title.steward" };
}
