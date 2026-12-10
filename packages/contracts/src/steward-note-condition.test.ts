// REQ-43 BC-8 (ISS-496): a steward note waiting for an issue to reach a status reads stale once that
// issue has reached it, though the item's basis never moved: the judge's REQ-43 still opened on
// "Next: re-plan ISS-496 … when ISS-1477 reaches awaiting_release" days after ISS-1477 had.
//
// @direct-test-of packages/contracts/src/steward.ts

import { describe, expect, it } from "vitest";
import {
	conditionPast,
	conditionsIn,
	noteConditionPast,
	noteConditionsOf,
} from "./steward.js";

const LINES = [
	"Waits on ISS-496 at in_progress.",
	"Next: re-plan ISS-496 against the new checks when ISS-1477 reaches awaiting_release.",
];
const at = (status: string) => (ref: string) =>
	ref === "ISS-1477" ? status : null;

describe("a steward note's condition on an issue", () => {
	it("names the issue and the status it waits for", () => {
		expect(noteConditionsOf(LINES[1] as string)).toEqual([
			{ ref: "ISS-1477", status: "awaiting_release" },
		]);
		expect(noteConditionsOf(LINES[0] as string)).toEqual([]);
	});

	it("reads stale once the issue stands at the status or past it, or was dropped", () => {
		for (const status of ["awaiting_release", "closed", "dropped"]) {
			expect(noteConditionPast(LINES, at(status)), status).toBe(true);
		}
	});

	it("stays current while the issue is short of it, parked, or unknown", () => {
		for (const status of [
			"open",
			"in_progress",
			"approved",
			"needs_info",
			"on_hold",
		]) {
			expect(noteConditionPast(LINES, at(status)), status).toBe(false);
		}
		expect(noteConditionPast(LINES, () => null)).toBe(false);
	});

	it("reads a note with no condition as current", () => {
		expect(
			noteConditionPast(
				["Waits on the release approval for 1.31.1."],
				at("closed"),
			),
		).toBe(false);
	});
});

describe("a condition worded as the judge read it on REQ-43 (ISS-496 round 3)", () => {
	const HELD = ["Held until ISS-1477 reaches awaiting release."];

	it("reads a status written with a space or a hyphen as the status it names", () => {
		expect(noteConditionsOf(HELD[0] as string)).toEqual([
			{ ref: "ISS-1477", status: "awaiting_release" },
		]);
		expect(noteConditionsOf("once ISS-9 reaches in-progress")).toEqual([
			{ ref: "ISS-9", status: "in_progress" },
		]);
		expect(noteConditionPast(HELD, at("closed"))).toBe(true);
		expect(noteConditionPast(HELD, at("approved"))).toBe(false);
	});

	it("reads a decision's own condition, which has no lead word", () => {
		const text = "ISS-1477 is recorded at awaiting_release";
		expect(conditionsIn(text, true)).toEqual([
			{ ref: "ISS-1477", status: "awaiting_release" },
		]);
		expect(conditionsIn(text)).toEqual([]);
		expect(conditionPast(text, at("closed"), true)).toBe(true);
		expect(conditionPast(text, at("in_progress"), true)).toBe(false);
	});

	it("does not read a plain fact about an issue as a condition", () => {
		expect(noteConditionPast(["ISS-1477 is closed."], at("closed"))).toBe(
			false,
		);
	});
});
