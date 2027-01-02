import { describe, expect, it } from "vitest";
import {
	GATE_CATALOG,
	GATE_IDS,
	type GateId,
	gateSays,
	gatesConfigSchema,
	KERNEL_RULES,
	projectGate,
	projectGates,
} from "./gate-profiles.js";
import { effectiveApprovals, personGateAct, personGatePermission } from "./person-gates.js";

const modeOf = (
	doc: Parameters<typeof projectGate>[0],
	id: GateId,
	policy: Parameters<typeof projectGate>[1] = null,
) => projectGate(doc, policy, id).mode;

describe("REQ-76 BC-1: the catalog names every policy gate, what it refuses and its default in each profile", () => {
	it("gives every gate a title, a refusal, a place and a default for strict, standard and yolo within its modes", () => {
		expect(GATE_CATALOG.length).toBeGreaterThan(20);
		for (const g of GATE_CATALOG) {
			expect(g.title, g.id).not.toBe("");
			expect(g.refuses, g.id).not.toBe("");
			expect(g.at, g.id).not.toBe("");
			for (const profile of ["strict", "standard", "yolo"] as const) {
				const d = g.defaults[profile];
				if (typeof d === "string") expect(g.modes, `${g.id} ${profile}`).toContain(d);
				else expect(d.key, `${g.id} ${profile}`).not.toBe("");
			}
		}
	});

	it("keeps the kernel out of the catalog", () => {
		const kernel = KERNEL_RULES.map((k) => k.id) as readonly string[];
		expect(GATE_IDS.filter((id) => kernel.includes(id))).toEqual([]);
	});
});

describe("REQ-76 BC-2: no gates declared reads as today's gates", () => {
	it("resolves an absent profile as standard, and a keyed gate from its own switch", () => {
		expect(projectGate(null, null, "issue_ready")).toMatchObject({
			profile: "standard",
			mode: "enforce",
			from: "profile",
		});
		expect(projectGate(null, null, "approval_admit")).toMatchObject({
			mode: "off",
			from: "key",
			key: "approvals.admit",
		});
		expect(modeOf({ approvals: { admit: true } }, "approval_admit")).toBe("enforce");
		expect(modeOf({ plan: { approval: { required: true } } }, "plan_approval")).toBe("enforce");
		expect(modeOf(null, "plan_approval")).toBe("off");
		expect(modeOf({ validation: { mergeCheck: "required" } }, "merge_check")).toBe("enforce");
		expect(modeOf(null, "independent_qa", { qa: "independent" })).toBe("enforce");
		expect(modeOf(null, "intake", { intake: { mode: "manual" } })).toBe("enforce");
		expect(modeOf({ release: { approval: { required: true } } }, "release_approval")).toBe("enforce");
	});

	it("leaves the person gates exactly as the approvals switches say", () => {
		expect(effectiveApprovals({ approvals: { agree: true } })).toMatchObject({ agree: true, admit: false });
	});
});

// REQ-79 r6 (owner ruling 2026-10-31): a project that never chose a profile lets its agents act
// first; a builder verdict, a design record, a pattern review, a scope hold and release criteria are
// the human control `strict` asks for. ISS-78 on adminhub-api (standard) voided 237 verdicts on these.
describe("REQ-79 r6: standard acts first, and strict holds", () => {
	const HELD_BY_STRICT = ["builder_verdict", "design_record", "patterns", "scope_hold", "release_criteria"] as const;

	it("asks none of them of a project with no gates, or under standard", () => {
		for (const id of HELD_BY_STRICT) {
			expect(modeOf(null, id), id).toBe("off");
			expect(modeOf({ gates: { profile: "standard" } }, id), id).toBe("off");
		}
	});

	it("enforces every one under strict, and release criteria where a project still asks for them", () => {
		for (const id of HELD_BY_STRICT) expect(modeOf({ gates: { profile: "strict" } }, id), id).toBe("enforce");
		expect(modeOf({ delivery: { verdictsRequired: true } }, "release_criteria")).toBe("enforce");
	});
});

// REQ-79 r6 BC-11, BC-12, BC-17: outside strict an agent does not wait on a person's paper. A
// requirement's agreement, a design's approval and a release's approval are strict's to require.
describe("REQ-79 r6: standard waits on no person's paper, and strict still does", () => {
	const OFF = ["link_requirement_agreed", "master_admitted_only"] as const;
	const ADVISED = ["requirement_ready", "requirement_acceptance", "workflow_approval"] as const;

	it("turns the paper gates off and the requirement and workflow checklists to advice, with or without a profile", () => {
		for (const doc of [null, { gates: { profile: "standard" as const } }]) {
			for (const id of OFF) expect(modeOf(doc, id), id).toBe("off");
			for (const id of ADVISED) expect(modeOf(doc, id), id).toBe("advise");
		}
	});

	it("keeps the issue-ready checklist enforcing its minimum under standard", () => {
		expect(modeOf(null, "issue_ready")).toBe("enforce");
	});

	it("advises release approval under standard, so a release says no person approved it, and enforces it where asked", () => {
		expect(projectGate(null, null, "release_approval")).toMatchObject({ mode: "advise", from: "key" });
		expect(modeOf({ release: { approval: { required: false } } }, "release_approval")).toBe("advise");
		expect(modeOf({ release: { approval: { required: true } } }, "release_approval")).toBe("enforce");
		expect(gatesConfigSchema.safeParse({ profile: "strict", overrides: { release_approval: "advise" } }).success).toBe(true);
	});

	it("enforces every one of them under strict", () => {
		const strict = { gates: { profile: "strict" as const } };
		for (const id of [...OFF, ...ADVISED, "release_approval", "issue_ready"] as const) {
			expect(modeOf(strict, id), id).toBe("enforce");
		}
	});
});

describe("REQ-76 profiles", () => {
	it("strict enforces every gate that has no switch of its own to read and can refuse", () => {
		const doc = { gates: { profile: "strict" as const } };
		for (const g of projectGates(doc, null)) {
			if (g.from === "profile" && (entryModes(g.id) as readonly string[]).includes("enforce")) expect(g.mode, g.id).toBe("enforce");
		}
		expect(modeOf(doc, "approval_admit")).toBe("enforce");
		expect(modeOf(doc, "plan_approval")).toBe("enforce");
	});

	it("yolo turns the acts BC-4..BC-9 name off or to advice, and keeps the take and feedback gates", () => {
		const doc = { gates: { profile: "yolo" as const }, approvals: { admit: true, agree: true } };
		expect(modeOf(doc, "issue_ready")).toBe("advise"); // BC-4
		expect(modeOf(doc, "link_requirement_agreed")).toBe("off"); // BC-4
		expect(modeOf(doc, "plan_approval")).toBe("off"); // BC-4
		expect(modeOf(doc, "requirement_ready")).toBe("advise"); // BC-5
		expect(modeOf(doc, "scope_hold")).toBe("off"); // BC-6
		expect(modeOf(doc, "builder_verdict")).toBe("off"); // BC-7
		expect(modeOf(doc, "release_approval")).toBe("off"); // BC-7
		expect(modeOf(doc, "issue_before_code")).toBe("off"); // BC-8
		expect(modeOf(doc, "master_admitted_only")).toBe("off"); // BC-9
		expect(modeOf(doc, "chat_files_issue")).toBe("off"); // BC-9
		// a switch set under standard does not outlive the profile that defers to it
		expect(modeOf(doc, "approval_admit")).toBe("off");
		expect(modeOf(doc, "take_blocked")).toBe("enforce");
		expect(modeOf(doc, "feedback_triage")).toBe("enforce");
	});
});

describe("REQ-76 BC-3: one gate is overridden on its own", () => {
	it("an override wins over the profile and names its key", () => {
		const doc = { gates: { profile: "yolo" as const, overrides: { scope_hold: "enforce" as const } } };
		expect(projectGate(doc, null, "scope_hold")).toMatchObject({
			mode: "enforce",
			from: "override",
			key: "gates.overrides.scope_hold",
		});
		expect(modeOf(doc, "design_record")).toBe("off");
	});

	it("refuses an override naming a kernel rule or an unknown gate, and a profile it does not know (BC-10)", () => {
		expect(gatesConfigSchema.safeParse({ profile: "yolo", overrides: { merged: "off" } }).success).toBe(false);
		expect(gatesConfigSchema.safeParse({ profile: "yolo", overrides: { nonsense: "off" } }).success).toBe(false);
		expect(gatesConfigSchema.safeParse({ profile: "loose" }).success).toBe(false);
	});
});

describe("ISS-809, REQ-79 r6: the project's declared validation gate holds under strict, and advises outside it", () => {
	it("is a policy gate with the codes it refuses by, enforced by strict and advising under standard and yolo", () => {
		expect(KERNEL_RULES.map((k) => k.id) as readonly string[]).not.toContain("declared_gate");
		const entry = GATE_CATALOG.find((g) => g.id === "declared_gate");
		expect(entry?.codes).toEqual([
			"RELEASE_GATE_CHECK_RED",
			"RELEASE_GATE_CHECK_PENDING",
			"RELEASE_GATE_CHECK_SILENT",
			"RELEASE_GATE_CHECK_UNREAD",
		]);
		expect(modeOf({ gates: { profile: "strict" } }, "declared_gate")).toBe("enforce");
		expect(modeOf(null, "declared_gate")).toBe("advise");
		expect(modeOf({ gates: { profile: "yolo" } }, "declared_gate")).toBe("advise");
	});

	it("takes an override to enforce on a standard project, and never off", () => {
		const enforced = { gates: { profile: "standard" as const, overrides: { declared_gate: "enforce" as const } } };
		expect(modeOf(enforced, "declared_gate")).toBe("enforce");
		expect(entryModes("declared_gate")).not.toContain("off");
	});
});

const entryModes = (id: GateId) => GATE_CATALOG.find((g) => g.id === id)?.modes ?? [];

describe("ISS-2415 (owner 2027-01-01: record agents' acts, never limit them)", () => {
	it("landing evidence refuses under no profile: it advises, or is off under yolo", () => {
		expect(entryModes("landing_evidence")).not.toContain("enforce");
		expect(GATE_CATALOG.find((g) => g.id === "landing_evidence")?.codes).toEqual([]);
		expect(modeOf({ gates: { profile: "strict" } }, "landing_evidence")).toBe("advise");
		expect(modeOf({ validation: { mergeCheck: "required" } }, "landing_evidence")).toBe("advise");
		expect(modeOf({ gates: { profile: "yolo" } }, "landing_evidence")).toBe("off");
	});

	it("the builder verdict gate decides only counting: it answers with no refusal code", () => {
		expect(GATE_CATALOG.find((g) => g.id === "builder_verdict")?.codes).toEqual([]);
	});
});

describe("REQ-76 BC-11: a refusal names the gate, the profile and the key", () => {
	it("says which gate, by what, and the override that relaxes it", () => {
		expect(gateSays(projectGate({ gates: { profile: "strict" } }, null, "scope_hold"))).toBe(
			"Gate scope_hold is enforced by this project's gate profile strict (gates.profile); gates.overrides.scope_hold relaxes it.",
		);
		expect(gateSays(projectGate({ approvals: { admit: true } }, null, "approval_admit"))).toBe(
			"Gate approval_admit is enforced by this project's approvals.admit setting, which its gate profile standard defers to; changing approvals.admit, or gates.overrides.approval_admit, relaxes it.",
		);
		expect(
			gateSays(projectGate({ gates: { profile: "yolo", overrides: { scope_hold: "enforce" } } }, null, "scope_hold")),
		).toContain("this project's override gates.overrides.scope_hold");
	});
});

// ISS-639, REQ-34 BC-25: triage asked feedback.approve before it had a switch, so it is on wherever a
// project sets nothing, under every profile, and a project turns it off with approvals.triage false
describe("ISS-639: the triage gate is on until a project turns it off", () => {
	const profiles = [null, { gates: { profile: "standard" as const } }, { gates: { profile: "yolo" as const } }];

	it("enforces approval_triage on a project that sets nothing, whatever its profile", () => {
		for (const doc of [...profiles, { gates: { profile: "strict" as const } }]) {
			expect(modeOf(doc, "approval_triage"), JSON.stringify(doc)).toBe("enforce");
		}
		expect(effectiveApprovals(null).triage).toBe(true);
		expect(personGatePermission(effectiveApprovals(null), "triage")).toBe("feedback.approve");
		expect(modeOf({ approvals: { triage: true } }, "approval_triage")).toBe("enforce");
	});

	it("turns off where approvals.triage is false outside strict, so a project writer routes", () => {
		for (const doc of profiles) {
			const off = { ...doc, approvals: { triage: false } };
			expect(modeOf(off, "approval_triage"), JSON.stringify(off)).toBe("off");
			expect(personGatePermission(effectiveApprovals(off), "triage")).toBe("project.write");
		}
		expect(modeOf({ gates: { profile: "strict" }, approvals: { triage: false } }, "approval_triage")).toBe("enforce");
		expect(modeOf({ gates: { profile: "standard", overrides: { approval_triage: "off" } } }, "approval_triage")).toBe("off");
	});

	it("leaves every other person gate off where nothing is set", () => {
		expect(effectiveApprovals(null)).toEqual({
			agree: false,
			revisions: false,
			breakdown: false,
			admit: false,
			accept: false,
			designs: false,
			triage: true,
		});
	});

	it("names the gate, its setting and what relaxes it in the act a refusal says", () => {
		expect(personGateAct(null, "triage")).toBe(
			"picking a feedback route, which this project asks a holder of feedback.approve to do (Gate approval_triage is enforced by this project's approvals.triage setting, which its gate profile standard defers to; changing approvals.triage, or gates.overrides.approval_triage, relaxes it),",
		);
		expect(personGateAct({ approvals: { triage: false } }, "triage")).toBe("picking a feedback route");
	});
});
