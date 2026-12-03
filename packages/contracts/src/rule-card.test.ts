import { describe, expect, it } from "vitest";
import {
	ledgerEntryOf,
	parseRuleCard,
	ruleLedgerCheck,
	unheldRules,
} from "./rule-card.js";

const CARD = {
	violation: "An issue closes while its live criterion is unmet",
	sensor: "the close transition reads the criterion verdicts",
	level: "refuse",
	threshold: "one unmet live criterion",
	redTest: "close-live-criterion-e2e: closing with a failed verdict is refused",
	owner: "delivery master",
};

describe("the rules ledger check", () => {
	it("goes red naming a planted rule that holds no card", () => {
		const check = ruleLedgerCheck([
			{ slug: "held-rule", title: "Held", card: CARD },
			{ slug: "planted-rule-with-no-card", title: "Planted", card: null },
		]);
		expect(check.ok).toBe(false);
		expect(check.unheld.map((r) => r.slug)).toEqual([
			"planted-rule-with-no-card",
		]);
		expect(check.says).toContain("planted-rule-with-no-card");
		expect(check.held).toBe(1);
	});

	it("is green when every rule holds a card, and an empty ledger is green", () => {
		expect(ruleLedgerCheck([{ slug: "a", title: "A", card: CARD }]).ok).toBe(
			true,
		);
		expect(ruleLedgerCheck([]).ok).toBe(true);
	});

	it("counts a stored card that no longer parses as no card", () => {
		expect(
			unheldRules([{ slug: "old", title: "Old", card: { violation: "x" } }]),
		).toEqual([
			{
				slug: "old",
				title: "Old",
				origin: "project",
				level: "none",
				owner: "the project",
			},
		]);
	});

	it("names the first few rules and the rest by count", () => {
		const many = Array.from({ length: 8 }, (_, i) => ({
			slug: `r-${i}`,
			title: "T",
			card: null,
		}));
		expect(ruleLedgerCheck(many).says).toContain("and 3 more");
	});
});

describe("parsing a card", () => {
	it("takes a whole card", () => {
		expect(parseRuleCard(CARD).ok).toBe(true);
	});
	it("refuses a blank field by path and a level that is none", () => {
		expect(parseRuleCard({ ...CARD, sensor: " " })).toMatchObject({
			ok: false,
			path: "/metadata/ruleCard/sensor",
		});
		expect(parseRuleCard({ ...CARD, level: "block" })).toMatchObject({
			ok: false,
			path: "/metadata/ruleCard/level",
		});
		expect(parseRuleCard("card")).toMatchObject({ ok: false });
	});
});

describe("a rule as a served read names it", () => {
	it("reads level none and an owner for a rule with no card, never omitted", () => {
		expect(ledgerEntryOf({ slug: "a", title: "A", card: null })).toEqual({
			slug: "a",
			title: "A",
			origin: "project",
			level: "none",
			owner: "the project",
			log: [],
			logNote: null,
		});
		expect(
			ledgerEntryOf({ slug: "o", title: "O", card: null, origin: "org" }),
		).toMatchObject({ level: "none", owner: "the org" });
	});
});
