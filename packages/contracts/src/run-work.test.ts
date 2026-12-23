import { describe, expect, it } from "vitest";
import {
	RUN_NAME_MAX,
	type RunWorkIssue,
	runNameFault,
	runWorkName,
	stewardRunTitle,
} from "./run-work.js";

// ISS-2094 criterion 16 (owner, 2026-12-23): a run's row read `run: ISS-1994+ISS-1995+ISS-2028+ISS-2030`,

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

// ISS-2094 criterion 17: the words a master names its run by
describe("a name a run is declared with", () => {
	it("holds words that say something, up to a row's line, counted in characters", () => {
		for (const name of [
			"Phòng chat đi qua receiver",
			"Judge ISS-2094 on the live build",
			"Gộp 8 nhánh vào dev",
			"ệ".repeat(RUN_NAME_MAX),
			"🧭".repeat(RUN_NAME_MAX),
		]) {
			expect(runNameFault(name), name).toBeNull();
		}
	});

	it("is never empty, past the line, or issue keys alone however they are joined", () => {
		expect(runNameFault("")).toBe("empty");
		expect(runNameFault(" \n ")).toBe("empty");
		expect(runNameFault("a".repeat(RUN_NAME_MAX + 1))).toBe("too_long");
		for (const keys of [
			"ISS-1",
			"ISS-1+ISS-2",
			"iss-1, ISS-2",
			"ISS-1 + REQ-76",
			"ISS-1+ISS-2+14 more",
		]) {
			expect(runNameFault(keys), keys).toBe("only_keys");
		}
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
