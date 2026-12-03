// The one rules ledger (ISS-1539, REQ-117 BC-1): the knowledge entries of kind `rule` ARE the ledger,
// and a rule's spec card (`@forge/contracts/rule-card`) rides the entry's `metadata.ruleCard`, with the
// log of its changes beside it in `metadata.ruleCardLog` (who, when, what, why). A rule with no card is
// UNHELD: listed and counted where the owner reads (`project-status` `unheldRules`), never refused. A
// card sent malformed is refused by name; a rewrite that sends none keeps the card the rule held
// (`knowledge/upsert.ts:baseSet`). The entry's own text changes are kept by `knowledge_entry_revisions`
// (the old text and when), which holds neither who nor why: the card's log does.

import type { KnowledgeRefusalCode } from '@forge/contracts/knowledge';
import {
  heldCardOf,
  type LedgerRule,
  parseRuleCard,
  RULE_CARD_LOG_MAX,
  type RuleCard,
  type RuleCardLogEntry,
  type RuleLedgerCheck,
  ruleLedgerCheck,
} from '@forge/contracts/rule-card';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { knowledgeEntries } from '../db/schema.js';
import { type RefusalError, refuser } from '../lib/refusal.js';
import type { MapWriter } from './module-fields.js';
import { orgAlwaysInjectOf } from './org-knowledge.js';

const refuse = refuser<KnowledgeRefusalCode>('KNOWLEDGE_REFUSED');

/** What a write sends for the card: the card itself and, beside it, why it was written. */
export interface RuleCardInput {
  kind: string;
  slug: string;
  ruleCard?: unknown;
  ruleCardWhy?: string | null | undefined;
}

/** The refusal of a card sent on anything but a rule, or one that does not parse; null otherwise. */
export function ruleCardRefusal(input: RuleCardInput): RefusalError | null {
  if (input.ruleCard === undefined) return null;
  if (input.kind !== 'rule') {
    return refuse(
      'KNOWLEDGE_REFUSED',
      `\`${input.slug}\` is a ${input.kind} and carries a \`ruleCard\`: only a rule holds a spec card. Send \`kind: "rule"\` or leave the card out.`,
      '/ruleCard',
    );
  }
  const parsed = parseRuleCard(input.ruleCard);
  if (parsed.ok) return null;
  return refuse(
    'KNOWLEDGE_REFUSED',
    `${input.slug}: ${parsed.detail}`,
    parsed.path.replace('/metadata', ''),
  );
}

const sameCard = (a: unknown, b: RuleCard) =>
  JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v;
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)),
  );
}

/**
 * The metadata a write stores for an entry that sends a card: the card, and the log with this change
 * appended where the card is new or moved. Reads the stored entry's card and log; an unchanged card
 * adds nothing.
 */
export async function metadataWithCard(
  input: RuleCardInput & { projectId: string; metadata?: Record<string, unknown> | undefined },
  writer: MapWriter | undefined,
  now: Date = new Date(),
): Promise<Record<string, unknown> | undefined> {
  if (input.ruleCard === undefined) return input.metadata;
  const parsed = parseRuleCard(input.ruleCard);
  if (!parsed.ok)
    throw new Error(`rule ledger: ${input.slug} card was not judged before the write`);
  const [stored] = await db
    .select({ metadata: knowledgeEntries.metadata })
    .from(knowledgeEntries)
    .where(
      and(eq(knowledgeEntries.projectId, input.projectId), eq(knowledgeEntries.slug, input.slug)),
    );
  const before = (stored?.metadata ?? {}) as Record<string, unknown>;
  const log = Array.isArray(before.ruleCardLog) ? (before.ruleCardLog as RuleCardLogEntry[]) : [];
  const had = before.ruleCard !== undefined && before.ruleCard !== null;
  const moved = !had || !sameCard(before.ruleCard, parsed.card);
  const entry: RuleCardLogEntry = {
    at: now.toISOString(),
    by: writer?.userId ?? 'unknown',
    agency: writer?.agency ?? 'agent',
    change: had ? 'card changed' : 'card set',
    why: input.ruleCardWhy?.trim() || null,
  };
  return {
    ...(input.metadata ?? {}),
    ruleCard: parsed.card,
    ruleCardLog: moved ? [...log, entry].slice(-RULE_CARD_LOG_MAX) : log,
  };
}

/** The SQL a rewrite's metadata takes: what it sends, and the card and log the stored entry holds where it sends none. */
export const metadataKeepingCard = sql`excluded.metadata || CASE WHEN excluded.metadata ? 'ruleCard' THEN '{}'::jsonb ELSE coalesce(jsonb_strip_nulls(jsonb_build_object('ruleCard', ${knowledgeEntries.metadata}->'ruleCard', 'ruleCardLog', ${knowledgeEntries.metadata}->'ruleCardLog')), '{}'::jsonb) END`;

/**
 * Every rule applied to the project: its own live rules with the card, owner and log each holds, and
 * the org's always-injected rulings (`org-knowledge.ts:orgAlwaysInjectOf`, the read the prompt's rules
 * block composes from), less one the project holds under the same slug, which takes its place as it
 * does in the prompt. An org ruling holds no card at the org layer, so it is owned by the org and
 * unheld, until the project writes its own carded entry under the slug.
 */
export async function readLedgerRules(projectId: string): Promise<LedgerRule[]> {
  const [rows, org, held] = await Promise.all([
    db
      .select({
        slug: knowledgeEntries.slug,
        title: knowledgeEntries.title,
        card: sql<unknown>`${knowledgeEntries.metadata}->'ruleCard'`,
        log: sql<unknown>`${knowledgeEntries.metadata}->'ruleCardLog'`,
      })
      .from(knowledgeEntries)
      .where(
        and(
          eq(knowledgeEntries.projectId, projectId),
          eq(knowledgeEntries.kind, 'rule'),
          isNull(knowledgeEntries.archivedAt),
        ),
      ),
    orgAlwaysInjectOf(projectId),
    db
      .select({ slug: knowledgeEntries.slug })
      .from(knowledgeEntries)
      .where(eq(knowledgeEntries.projectId, projectId)),
  ]);
  const taken = new Set(held.map((r) => r.slug));
  const own: LedgerRule[] = rows.map((r) => ({
    slug: r.slug,
    title: r.title,
    card: r.card,
    origin: 'project',
    owner: heldCardOf(r)?.owner ?? null,
    log: Array.isArray(r.log) ? (r.log as RuleCardLogEntry[]) : [],
  }));
  const ofOrg: LedgerRule[] = org
    .filter((r) => !taken.has(r.slug))
    .map((r) => ({
      slug: r.slug,
      title: r.title,
      card: null,
      origin: 'org',
      owner: 'the org',
      log: [],
    }));
  return [...own, ...ofOrg];
}

/** The ledger check over a project: red, naming each rule, while any holds no card. */
export async function readRuleLedgerCheck(projectId: string): Promise<RuleLedgerCheck> {
  return ruleLedgerCheck(await readLedgerRules(projectId));
}
