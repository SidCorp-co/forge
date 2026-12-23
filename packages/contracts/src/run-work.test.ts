import { describe, expect, it } from "vitest";
import { type RunWorkIssue, runWorkName, stewardRunTitle } from "./run-work.js";

// ISS-2094 criterion 16 (owner, 2026-12-23): a run's row read `run: ISS-1994+ISS-1995+ISS-2028+ISS-2030`,
// which names nothing a person knows.

const issue = (
	n: number,
	over: Partial<RunWorkIssue> = {},
): RunWorkIssue => ({
	key: `ISS-${n}`,
	title: `Work ${n}`,
	parent: null,
	...over,
});
const PARENT = { key: "ISS-2094", title: "Masters keep working" };

describe("the name of a run's work", () => {
	it("is the issue's title, never its key, for a run over one issue", () => {
		expect(runWorkName([issue(1994)])).toEqual({
			key: "ISS-1994",
			title: "Work 1994",
			more: 0,
		});
	});

	it("is the first issue's title and how many more share the run", () => {
		const name = runWorkName([issue(1994), issue(1995), issue(2028)]);
		expect(name).toEqual({ key: "ISS-1994", title: "Work 1994", more: 2 });
		expect(name?.title).not.toMatch(/ISS-\d/);
	});

	it("is the parent's title where the first issue was folded into one", () => {
		expect(
			runWorkName([issue(2054, { parent: PARENT }), issue(1995)]),
		).toEqual({ ...PARENT, more: 1 });
	});

	it("falls to the next title held, never to a blank, and to none where no issue holds one", () => {
		const blank = { key: "ISS-9", title: "  " };
		expect(runWorkName([issue(1, { parent: blank })])?.title).toBe("Work 1");
		expect(runWorkName([issue(1, { title: " " }), issue(2)])?.title).toBe(
			"Work 2",
		);
		expect(runWorkName([issue(1, { title: "" })])).toBeNull();
		expect(runWorkName([])).toBeNull();
		expect(runWorkName(undefined)).toBeNull();
	});

	it("keeps a long title whole: the row cuts it and its hover reads it", () => {
		const title = "A".repeat(400);
		expect(runWorkName([issue(1, { title })])?.title).toBe(title);
	});
});

describe("what a steward run is", () => {
	it("names the act it was opened for in one or two words", () => {
		expect(stewardRunTitle(["triage_draft"]).key).toBe("runs.title.triage");
		expect(stewardRunTitle(["release_followthrough"]).key).toBe(
			"runs.title.releaseCheck",
		);
		expect(stewardRunTitle(["an_act_of_a_later_build"]).key).toBe(
			"runs.title.steward",
		);
	});
});
