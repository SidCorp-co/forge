// The spec card of a rule the harness holds (ISS-1539, REQ-117 BC-1). A rule is a knowledge entry of
// kind `rule`; its card rides the entry's `metadata.ruleCard`, so the knowledge-rule records are the
// ONE ledger and no second store exists. A rule with no card is UNHELD: only a prompt line or a memory
// holds it. Nothing is refused for a missing card (the level for the rule ledger itself is `observe`):
// the rule is listed and counted where the owner reads.

/** How hard the harness holds a rule: watch it, say so, send the issue back, or refuse the input. */
export const RULE_ENFORCEMENT_LEVELS = [
	"observe",
	"warn",
	"reopen",
	"refuse",
] as const;
export type RuleEnforcementLevel = (typeof RULE_ENFORCEMENT_LEVELS)[number];

/** The card's text fields, each a short plain sentence. */
export const RULE_CARD_TEXT_FIELDS = [
	"violation",
	"sensor",
	"threshold",
	"redTest",
	"owner",
] as const;
export type RuleCardTextField = (typeof RULE_CARD_TEXT_FIELDS)[number];

export const RULE_CARD_TEXT_MAX = 600;

export const RULE_CARD_SHAPE = `ruleCard: { violation (what a violation is), sensor (what reads it), level (${RULE_ENFORCEMENT_LEVELS.join(" | ")}), threshold (when it counts), redTest (the test that goes red without it), owner (who answers for it) }, every text at most ${RULE_CARD_TEXT_MAX} characters`;

export interface RuleCard {
	violation: string;
	sensor: string;
	level: RuleEnforcementLevel;
	threshold: string;
	redTest: string;
	owner: string;
}

/** One change of a rule's card: when, who, what moved and why (the card's own audit log). */
export interface RuleCardLogEntry {
	at: string;
	by: string;
	agency: "human" | "agent";
	change: "card set" | "card changed" | "card removed";
	why: string | null;
}

/** The most log entries an entry keeps, newest last. */
export const RULE_CARD_LOG_MAX = 50;

export type ParsedRuleCard =
	| { ok: true; card: RuleCard }
	| { ok: false; path: string; detail: string };

const bad = (path: string, detail: string): ParsedRuleCard => ({
	ok: false,
	path,
	detail: `${detail}. Valid: ${RULE_CARD_SHAPE}.`,
});

/** A card as sent: every field present and valid, or the first thing wrong, by path. */
export function parseRuleCard(raw: unknown): ParsedRuleCard {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return bad("/metadata/ruleCard", "`ruleCard` is not an object");
	}
	const o = raw as Record<string, unknown>;
	const out: Record<string, string> = {};
	for (const f of RULE_CARD_TEXT_FIELDS) {
		const v = o[f];
		if (typeof v !== "string" || v.trim() === "") {
			return bad(
				`/metadata/ruleCard/${f}`,
				`\`ruleCard.${f}\` is missing or blank`,
			);
		}
		if (v.trim().length > RULE_CARD_TEXT_MAX) {
			return bad(
				`/metadata/ruleCard/${f}`,
				`\`ruleCard.${f}\` is over ${RULE_CARD_TEXT_MAX} characters`,
			);
		}
		out[f] = v.trim();
	}
	const level = o.level;
	if (!(RULE_ENFORCEMENT_LEVELS as readonly unknown[]).includes(level)) {
		return bad(
			"/metadata/ruleCard/level",
			`\`ruleCard.level\` is ${JSON.stringify(level)}, not an enforcement level`,
		);
	}
	return { ok: true, card: { ...out, level } as unknown as RuleCard };
}

/** A rule as the ledger reads it. */
export interface LedgerRule {
	slug: string;
	title: string;
	/** The raw `metadata.ruleCard`; whatever is stored. */
	card: unknown;
	/** Where the rule is held: the project's own entry, or its org's ruling injected into every prompt. */
	origin?: "project" | "org";
	/** Who answers for it: the card's owner, `the org` for an org ruling that holds none, null otherwise. */
	owner?: string | null;
	/** The card's audit log (who, when, what, why); an org ruling keeps none. */
	log?: RuleCardLogEntry[];
}

/** The card a rule holds, or null where it holds none or a stored one no longer parses. */
export function heldCardOf(rule: Pick<LedgerRule, "card">): RuleCard | null {
	if (rule.card === undefined || rule.card === null) return null;
	const parsed = parseRuleCard(rule.card);
	return parsed.ok ? parsed.card : null;
}

/** The rules with no card, by slug: the UNHELD list. */
export function unheldRules(
	rules: readonly LedgerRule[],
): { slug: string; title: string; origin?: "project" | "org" }[] {
	return rules
		.filter((r) => heldCardOf(r) === null)
		.map((r) => ({
			slug: r.slug,
			title: r.title,
			...(r.origin ? { origin: r.origin } : {}),
		}))
		.sort((a, b) => a.slug.localeCompare(b.slug));
}

/** The ledger check: red, naming each rule, while any rule holds no card. */
export interface RuleLedgerCheck {
	ok: boolean;
	total: number;
	held: number;
	unheld: { slug: string; title: string; origin?: "project" | "org" }[];
	/** The one line a reader gets: green, or red naming the rules (the first few). */
	says: string;
}

const NAMED_MAX = 5;

export function ruleLedgerCheck(rules: readonly LedgerRule[]): RuleLedgerCheck {
	const unheld = unheldRules(rules);
	const says =
		unheld.length === 0
			? `all ${rules.length} rules hold a card`
			: `UNHELD: ${unheld
					.slice(0, NAMED_MAX)
					.map((r) => r.slug)
					.join(
						", ",
					)}${unheld.length > NAMED_MAX ? ` and ${unheld.length - NAMED_MAX} more` : ""} hold no spec card (${RULE_CARD_SHAPE})`;
	return {
		ok: unheld.length === 0,
		total: rules.length,
		held: rules.length - unheld.length,
		unheld,
		says,
	};
}
