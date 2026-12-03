// ISS-1546 (REQ-116 BC-4): the design-approval dispatch gate is gone, with no second path. A refusal
// code that returns, in a registry or in any source of the two packages that speak it, goes red here.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GATE_IDS } from "./gate-profiles.js";
import { ISSUE_TRANSITION_REFUSAL_CODES } from "./issue-machine.js";
import { ISSUE_WITHHELD_CODES } from "./issue-standing.js";
import { DESIGN_REFUSAL_CODES } from "./workflows.js";

const GONE = ["WORKFLOW_DESIGN_NOT_APPROVED", "design_approved_for_build"] as const;

const sourcesUnder = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === "node_modules" || name === "dist" ? [] : sourcesUnder(path);
		return /\.(ts|tsx)$/.test(name) ? [path] : [];
	});

describe("the design-approval dispatch gate is gone", () => {
	it("is in no gate catalog and no refusal registry", () => {
		expect(GATE_IDS as readonly string[]).not.toContain("design_approved_for_build");
		for (const codes of [ISSUE_TRANSITION_REFUSAL_CODES, ISSUE_WITHHELD_CODES, DESIGN_REFUSAL_CODES]) {
			expect(codes as readonly string[]).not.toContain("WORKFLOW_DESIGN_NOT_APPROVED");
		}
	});

	it("is named in no source of contracts or core", () => {
		const here = dirname(fileURLToPath(import.meta.url));
		const roots = [here, join(here, "../../core/src"), join(here, "../../core/tests")];
		const self = fileURLToPath(import.meta.url);
		const found = roots
			.flatMap(sourcesUnder)
			.filter((p) => p !== self)
			.filter((p) => GONE.some((word) => readFileSync(p, "utf8").includes(word)));
		expect(found).toEqual([]);
	});
});
