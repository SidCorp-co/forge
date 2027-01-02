import type { RefusalStatuses } from "./refusal.js";

// The codes a knowledge entry write refuses under.

export const KNOWLEDGE_REFUSAL_CODES = [
	"KNOWLEDGE_REFUSED",
	"KNOWLEDGE_READ_WHEN_SHAPE",
	"KNOWLEDGE_LESSON_OWNED",
	"KNOWLEDGE_DECIDERS_SHAPE",
	"KNOWLEDGE_DECLARATION_NOT_ADMIN",
	"KNOWLEDGE_PROVENANCE_MISSING",
	"KNOWLEDGE_SUBJECT_HELD",
] as const;

export type KnowledgeRefusalCode = (typeof KNOWLEDGE_REFUSAL_CODES)[number];

export const KNOWLEDGE_REFUSAL_STATUSES = {
	KNOWLEDGE_SUBJECT_HELD: 409,
} as const satisfies RefusalStatuses<KnowledgeRefusalCode>;

// What an entry of knowledge or memory is (REQ-89 BC-4): a verified fact, a hypothesis, or a
// convention the owner settled. A write that names none is stored as a `hypothesis` and answered
// with a warning: an inference written down never becomes a fact by being written (ISS-1121).
export const CURATED_ENTRY_TYPES = [
	"fact",
	"hypothesis",
	"convention",
] as const;
export type CuratedEntryType = (typeof CURATED_ENTRY_TYPES)[number];

/** What a write that names no type is stored as. */
export const CURATED_ENTRY_TYPE_DEFAULT: CuratedEntryType = "hypothesis";

/** The shape a warning names for the type. */
export const CURATED_ENTRY_TYPE_SHAPE =
	'type: "fact" (verified against what is live, naming what verified it), "hypothesis" (inferred, to be checked) or "convention" (a way of working the owner settled)';

/**
 * A curation answer a write left out, said back on the write's answer (ISS-1121): the write is
 * accepted as the owner ruled (teach, never block), stored with the default the warning names, and
 * listed as owing it until a rewrite answers it.
 */
export interface CurationWarning {
	/**
	 * CURATION_OWED: an answer left out. ENDING_UNOBSERVED: an `endsWhen` naming nothing core can see
	 * happen (ISS-1156). CODE_BLOCK_LONG: a memory stored with a long fenced code block (ISS-1251).
	 * SOURCE_ANCHOR_MISSING: a source and re-check condition that name no path, route, config key or
	 * rule, so no change can mark the entry stale (ISS-1543, REQ-117 BC-8). NEAR_ENTRY: a close entry (ISS-2363).
	 */
	code:
		| "CURATION_OWED"
		| "ENDING_UNOBSERVED"
		| "CODE_BLOCK_LONG"
		| "SOURCE_ANCHOR_MISSING"
		| "NEAR_ENTRY";
	/** The field left out, as a JSON pointer into the write. */
	path: string;
	detail: string;
}

/**
 * A re-check a change flagged on an entry (REQ-89 BC-5): a landing touching a path, route or config
 * the entry names, or a rule the entry names being rewritten. A rewrite of the entry clears it.
 */
export interface RecheckDue {
	since: string;
	/** What changed: `ISS-12` for a landing, `rule <slug>` for a rule. */
	by: string;
	/** Each anchor of the entry the change met. */
	matched: string[];
}

// What a knowledge entry rests on, where it applies and when it stops being true (ISS-1064). An entry
// of one of these kinds, and every org entry, is written with all three or refused
// `KNOWLEDGE_PROVENANCE_MISSING` naming each one left out. A lesson keeps its own provenance in the
// lessons module; an overview, scenario or glossary describes rather than asserts, and owes none.
export const KNOWLEDGE_PROVENANCE_KINDS = [
	"reference",
	"guide",
	"workflow",
	"rule",
] as const;
export type KnowledgeProvenanceKind =
	(typeof KNOWLEDGE_PROVENANCE_KINDS)[number];

export const KNOWLEDGE_PROVENANCE_FIELDS = [
	"source",
	"scope",
	"recheckWhen",
] as const;
export type KnowledgeProvenanceField =
	(typeof KNOWLEDGE_PROVENANCE_FIELDS)[number];

export const KNOWLEDGE_SOURCE_MAX = 2000;
export const KNOWLEDGE_SCOPE_MAX = 500;
export const KNOWLEDGE_RECHECK_WHEN_MAX = 1000;

/** The longest each provenance field may be, by field. */
export const KNOWLEDGE_PROVENANCE_MAX: Record<
	KnowledgeProvenanceField,
	number
> = {
	source: KNOWLEDGE_SOURCE_MAX,
	scope: KNOWLEDGE_SCOPE_MAX,
	recheckWhen: KNOWLEDGE_RECHECK_WHEN_MAX,
};

/** Each field's own shape: what it holds, its length and an example, as a refusal names it. */
export const KNOWLEDGE_PROVENANCE_FIELD_SHAPES: Record<
	KnowledgeProvenanceField,
	string
> = {
	source:
		`source: string (1-${KNOWLEDGE_SOURCE_MAX}), what the entry rests on: \`file.ts:symbol\` anchors, ` +
		`an issue or requirement key, or a URL, e.g. "packages/core/src/knowledge/upsert.ts:upsertKnowledgeEntries, ISS-1064"`,
	scope: `scope: string (1-${KNOWLEDGE_SCOPE_MAX}), where it applies, e.g. "every knowledge write of this project"`,
	recheckWhen:
		`recheckWhen: string (1-${KNOWLEDGE_RECHECK_WHEN_MAX}), the change that means it needs re-checking, ` +
		`e.g. "upsertKnowledgeEntries moves or the knowledge kinds change"`,
};

/** The shape a refusal names: the three fields, what each holds and an example of each. */
export const KNOWLEDGE_PROVENANCE_SHAPE = `{ ${KNOWLEDGE_PROVENANCE_FIELDS.map((f) => KNOWLEDGE_PROVENANCE_FIELD_SHAPES[f]).join("; ")} }`;

/** The three fields as a read answers them: null on an entry written before they were asked for. */
export interface KnowledgeProvenance {
	source: string | null;
	scope: string | null;
	recheckWhen: string | null;
}

// What an always-inject knowledge entry may cost every prompt, and what flagging one does and does not buy.
export const ALWAYS_INJECT_MAX_CHARS = 6000;

/**
 * The always-on entries served past `ALWAYS_INJECT_MAX_CHARS`, from the first whose text crosses it:
 * named in the orientation and on the Budgets panel until the steward's merge brings the pile back
 * under, never cut (ISS-1251 c5).
 */
export function alwaysPastCap<T extends { text: string }>(
	facts: readonly T[],
): T[] {
	let size = 0;
	const at = facts.findIndex((f) => {
		size += f.text.length;
		return size > ALWAYS_INJECT_MAX_CHARS;
	});
	return at < 0 ? [] : facts.slice(at);
}

export const ALWAYS_INJECT_GUARANTEE_NOTE =
	"Flagging a fact always-inject guarantees it is READ, never that it was DONE: the body " +
	"reaches every agent prompt, and nothing checks whether the agent followed it.";

export const ALWAYS_INJECT_ENFORCEMENT_NOTE =
	"No gate refuses a step that ignored an always-inject rule, no step is asked whether it " +
	"complied, and no surface counts how often one was obeyed; what was injected is visible " +
	"afterwards on the job, whether it was followed is recorded nowhere. No obligation on this " +
	"deployment has a readback today: the one that did was the UX contract, whose rules carried " +
	"ids for agents to cite back, and it was retired because in sixteen days of always " +
	"injecting it on twelve projects it was cited back zero times. So the price is known and " +
	"nobody is paying it: write the rule so that an agent following it leaves evidence a human " +
	"can look at, and expect no gate to ask for that evidence.";

/**
 * The rule a stale source breaks (ISS-1543, REQ-117 BC-8): a change met an anchor of a stored source,
 * which owes a re-check before anyone relies on it; named on each finding of the freshness read.
 */
export const SOURCE_FRESHNESS_RULE = "stale_source_owes_recheck";
/** The rule an anchorless source breaks: nothing a change touches can mark it stale. */
export const SOURCE_ANCHOR_RULE = "source_without_anchor";
export const SOURCE_USED_STALE_RULE = "stale_source_used_without_recheck";

/** One stored source the freshness read names, by what it is and why it is listed. */
export interface SourceFreshnessItem {
	/** A knowledge entry by slug, or a lesson as `L-<n>`. */
	ref: string;
	store: "knowledge" | "lesson";
	/** The knowledge kind, or `lesson`. */
	kind: string;
	rule:
		| typeof SOURCE_FRESHNESS_RULE
		| typeof SOURCE_ANCHOR_RULE
		| typeof SOURCE_USED_STALE_RULE;
	/** The anchors a change met, as the flag names them; empty on an anchorless source. */
	matched: string[];
	/** What changed (`ISS-12`, `rule <slug>`); null on an anchorless source. */
	by: string | null;
	/** When it was marked stale; null on an anchorless source. */
	since: string | null;
	/** Whole days stale at `asOf`; null on an anchorless source. */
	ageDays: number | null;
	/** True where the source is still served to agents though stale: a rule or a glossary entry. */
	servedWhileStale: boolean;
	usesWhileStale: number;
	/** The last time a write or re-check confirmed it; null where none did. */
	verifiedAt: string | null;
}

/** A project's stored sources measured for freshness (ISS-1543): observe-only, nothing here refuses or moves a record. */
export interface SourceFreshness {
	asOf: string;
	/** Sources of the kinds that carry anchors: reference, guide, workflow, rule, and approved or held lessons. */
	sources: number;
	stale: number;
	/** Of `stale`, those still served to agents until re-checked. */
	servedWhileStale: number;
	oldestStaleDays: number | null;
	usesWhileStale: number;
	withoutAnchor: number;
	/** Knowledge entries holding no `verifiedAt`: written before it was kept. */
	unverified: number;
	items: SourceFreshnessItem[];
}
