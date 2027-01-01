// @direct-test-of packages/contracts/src/tiers.ts
import { describe, expect, it } from "vitest";
import {
	effectiveTierAllows,
	ORG_TIER_ALLOWS,
	TIER_BOUNDARY,
	previewTierOn,
	readTierPolicy,
	tierAllowsProblems,
	tierOfResource,
	tierReachOf,
} from "./tiers.js";

const facts = (
	environments: Record<string, string> = {},
	declared: Record<string, "sandbox" | "development" | "staging" | "production"> = {},
) => ({ environments, declared, allows: effectiveTierAllows(undefined) });

describe("the tier a resource reads as", () => {
	it("reads an undeclared resource as the strictest tier", () => {
		expect(tierOfResource({ kind: "environment", name: "mystery" }, facts()).tier).toBe("production");
		expect(tierOfResource({ kind: "secret", name: null }, facts()).tier).toBe("production");
	});

	it("reads an undeclared box as development, whatever environment shares its name, and a declared one as declared", () => {
		const box = { kind: "box", name: "browser" } as const;
		expect(tierOfResource(box, facts())).toEqual({
			tier: "development",
			via: "box:browser is not declared, and a box reads as development unless it is declared otherwise",
		});
		expect(tierOfResource(box, facts({ browser: "production" })).tier).toBe("development");
		expect(tierReachOf(box, "write", facts()).reach).toBe("allow");
		expect(tierOfResource(box, facts({}, { "box:browser": "staging" })).tier).toBe("staging");
	});

	it("reads the document's environment tier, and the project's declaration over it", () => {
		const f = facts({ dev: "production", pr: "preview" });
		expect(tierOfResource({ kind: "environment", name: "pr" }, f).tier).toBe("sandbox");
		expect(tierOfResource({ kind: "environment", name: "dev" }, f).tier).toBe("production");
		const declared = facts({ dev: "production" }, { "environment:dev": "development" });
		expect(tierOfResource({ kind: "environment", name: "dev" }, declared).tier).toBe("development");
	});

	it("reads a server's own environment, a preview or secret by the environment it is on", () => {
		expect(tierOfResource({ kind: "server", name: "a", serverEnvironment: "stg" }, facts()).tier).toBe("staging");
		const f = facts({ stg: "staging" });
		for (const kind of ["preview", "secret"] as const) {
			expect(tierOfResource({ kind, name: "stg" }, f).tier).toBe("staging");
		}
	});
});

describe("a preview's tier (REQ-141 BC-1)", () => {
	const environments = { dev: "dev", live: "production" };
	it("is its own declaration, else its environment's, the policy's declaration of that included", () => {
		const tier = (declared: Parameters<typeof facts>[1]) =>
			tierOfResource({ kind: "preview", name: "dev" }, facts(environments, declared)).tier;
		expect(tier({})).toBe("development");
		expect(tier({ "environment:dev": "staging" })).toBe("staging");
		expect(tier({ "environment:dev": "staging", "preview:dev": "sandbox" })).toBe("sandbox");
	});

	it("is held to the stricter of itself and the environment it talks to", () => {
		const on = (name: string, declared: Parameters<typeof facts>[1]) =>
			previewTierOn(name, facts(environments, declared)).tier;
		expect(on("dev", { "preview:dev": "production" })).toBe("production");
		expect(on("live", { "preview:live": "sandbox" })).toBe("production");
		expect(on("dev", {})).toBe("development");
	});
});

describe("what a tier allows", () => {
	it("starts from the org policy and stays inside the boundary", () => {
		expect(tierAllowsProblems(undefined)).toEqual([]);
		expect(tierReachOf({ kind: "server", name: "a", serverEnvironment: "prod" }, "write", facts()).reach).toBe("allow");
		for (const t of Object.keys(ORG_TIER_ALLOWS) as (keyof typeof ORG_TIER_ALLOWS)[]) {
			expect(tierAllowsProblems({ [t]: ORG_TIER_ALLOWS[t] })).toEqual([]);
		}
		// ISS-2418: the kernel forces no person's approval on any tier, nor does the starting policy
		for (const t of Object.keys(TIER_BOUNDARY) as (keyof typeof TIER_BOUNDARY)[]) {
			expect(TIER_BOUNDARY[t]).toEqual({ read: "allow", write: "allow", configure: "allow" });
			expect(ORG_TIER_ALLOWS[t]).toEqual({ read: "allow", write: "allow", configure: "allow" });
		}
	});

	it("holds approval only where a project's own policy chooses it (ISS-2418)", () => {
		const own = { ...facts(), allows: effectiveTierAllows({ production: { configure: "approval" } }) };
		const env = { kind: "environment", name: "live" } as const;
		expect(tierReachOf(env, "configure", own).reach).toBe("approval");
		expect(tierReachOf(env, "write", own).reach).toBe("allow");
		expect(tierAllowsProblems({ production: { configure: "approval", write: "refuse" } })).toEqual([]);
	});

	it("names a setting that contradicts another", () => {
		const against = tierAllowsProblems({ development: { write: "approval" } });
		expect(against.map((p) => p.code)).toEqual(["TIER_ALLOW_CONTRADICTS"]);
		expect(against[0]?.path).toBe("/body/allows/staging/write");
	});

	it("reads a policy body whole and names each fault in it at its path", () => {
		expect(readTierPolicy("{}")).toEqual({ ok: true, policy: {} });
		const codesAt = (body: string) => {
			const read = readTierPolicy(body);
			return read.ok ? [] : read.problems.map((p) => [p.code, p.path]);
		};
		expect(codesAt("staging may write")).toEqual([["TIER_POLICY_MALFORMED", "/body"]]);
		expect(codesAt('{"allow":{}}')).toEqual([["TIER_POLICY_MALFORMED", "/body/allow"]]);
		expect(codesAt('{"allows":{"staging":{"write":"maybe"}}}')).toEqual([
			["TIER_POLICY_MALFORMED", "/body/allows/staging/write"],
		]);
		expect(codesAt('{"allows":{"production":{"write":"allow"}}}')).toEqual([]);
	});
});
