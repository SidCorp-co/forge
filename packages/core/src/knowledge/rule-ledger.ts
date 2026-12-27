// The one rules ledger (ISS-1539, REQ-117 BC-1): the knowledge entries of kind `rule` ARE the ledger,
// and a rule's spec card (`@forge/contracts/rule-card`) rides the entry's `metadata.ruleCard`, with the
// log of its changes beside it in `metadata.ruleCardLog` (who, when, what, why). A rule with no card is
// UNHELD: listed and counted where the owner reads (`project-status` `unheldRules`), never refused. A
// card sent malformed is refused by name; a rewrite that sends none keeps the card the rule held
// (`knowledge/upsert.ts:baseSet`). The entry's own text changes are kept by `knowledge_entry_revisions`
// (the old text and when, kept since migration 0630), which holds neither who nor why: the card's log
// does. The ledger's log for a project rule is both, merged by time: its card changes and its text
// edits, an edit's author read `unknown` because the revision never held one. An org ruling holds
// no card, so its log is `org_knowledge_entry_revisions` (who and when each edit replaced the text),
// kept since migration 0704: the edits before it were never kept, and the log says so.

import type { KnowledgeRefusalCode } from '@forge/contracts/knowledge';
import {
  heldCardOf,
  type LedgerRule,
  ledgerEntryOf,
  parseRuleCard,
  RULE_CARD_LOG_MAX,
  type RuleCard,
  type RuleCardLogEntry,
  type RuleLedgerCheck,
  type RuleLedgerEntry,
  ruleLedgerCheck,
} from '@forge/contracts/rule-card';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  knowledgeEntries,
  knowledgeEntryRevisions,
  orgKnowledgeEntries,
  orgKnowledgeEntryRevisions,
  projects,
} from '../db/schema.js';
import { type RefusalError, refuser } from '../lib/refusal.js';
import type { MapWriter } from './module-fields.js';
import { orgAlwaysInjectOf, orgEntryForProject } from './org-knowledge.js';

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
  return { ...(input.metadata ?? {}), ...cardChange(before, parsed.card, input, writer, now) };
}

/** `ruleCard` and its log as a write of `card` over `before` leaves them: an unchanged card adds nothing. */
export function cardChange(
  before: Record<string, unknown>,
  card: RuleCard,
  input: Pick<RuleCardInput, 'ruleCardWhy'>,
  writer: MapWriter | undefined,
  now: Date = new Date(),
): { ruleCard: RuleCard; ruleCardLog: RuleCardLogEntry[] } {
  const log = Array.isArray(before.ruleCardLog) ? (before.ruleCardLog as RuleCardLogEntry[]) : [];
  const had = before.ruleCard !== undefined && before.ruleCard !== null;
  const moved = !had || !sameCard(before.ruleCard, card);
  const entry: RuleCardLogEntry = {
    at: now.toISOString(),
    by: writer?.userId ?? 'unknown',
    agency: writer?.agency ?? 'agent',
    change: had ? 'card changed' : 'card set',
    why: input.ruleCardWhy?.trim() || null,
  };
  return { ruleCard: card, ruleCardLog: moved ? [...log, entry].slice(-RULE_CARD_LOG_MAX) : log };
}

/**
 * A card sent to a project slug that holds no entry, over an org ruling of that slug: the write would
 * create a project copy that takes the ruling's place, so it is refused with where the card goes.
 */
export async function orgRulingCardRefusal(
  input: RuleCardInput & { projectId: string },
): Promise<RefusalError | null> {
  if (input.ruleCard === undefined) return null;
  const [held] = await db
    .select({ id: knowledgeEntries.id })
    .from(knowledgeEntries)
    .where(
      and(eq(knowledgeEntries.projectId, input.projectId), eq(knowledgeEntries.slug, input.slug)),
    );
  if (held) return null;
  const org = await orgEntryForProject(input.projectId, input.slug);
  if (org?.injection !== 'always') return null;
  return refuse(
    'KNOWLEDGE_REFUSED',
    `\`${input.slug}\` is the organization’s ruling: a project write would create a copy that takes its place in this project. Its card is written at the organization layer by an org admin, PUT /api/orgs/${org.orgId}/knowledge/${input.slug} with the ruling’s text and \`ruleCard\`.`,
    '/ruleCard',
  );
}

/** The SQL a rewrite's metadata takes: what it sends, and the card and log the stored entry holds where it sends none. */
export const metadataKeepingCard = sql`excluded.metadata || CASE WHEN excluded.metadata ? 'ruleCard' THEN '{}'::jsonb ELSE coalesce(jsonb_strip_nulls(jsonb_build_object('ruleCard', ${knowledgeEntries.metadata}->'ruleCard', 'ruleCardLog', ${knowledgeEntries.metadata}->'ruleCardLog')), '{}'::jsonb) END`;

/** Said beside every org ruling's log: what it cannot hold. */
export const ORG_LOG_NOTE =
  'Edits of an org ruling are logged from the day its log began; earlier edits were never kept and are not listed.';

/** Said beside every project rule's log: what it cannot hold. */
export const PROJECT_LOG_NOTE =
  'Text edits of a project rule are logged from the day its text history began, with when and never who; earlier edits were never kept and are not listed.';

/** Each project entry's text edits, oldest first: one entry per edit that replaced its text or title, author unknown. */
async function projectEditsOf(entryIds: string[]): Promise<Map<string, RuleCardLogEntry[]>> {
  const out = new Map<string, RuleCardLogEntry[]>();
  if (entryIds.length === 0) return out;
  const rows = await db
    .select({
      entryId: knowledgeEntryRevisions.entryId,
      at: knowledgeEntryRevisions.replacedAt,
    })
    .from(knowledgeEntryRevisions)
    .where(inArray(knowledgeEntryRevisions.entryId, entryIds))
    .orderBy(asc(knowledgeEntryRevisions.replacedAt));
  for (const r of rows) {
    const list = out.get(r.entryId) ?? [];
    list.push({
      at: r.at.toISOString(),
      by: 'unknown',
      agency: 'unknown',
      change: 'text changed',
      why: null,
    });
    out.set(r.entryId, list);
  }
  return out;
}

/** A project rule's log: its card changes and its text edits, oldest first. */
const mergedLog = (card: unknown, edits: RuleCardLogEntry[] = []): RuleCardLogEntry[] =>
  [...(Array.isArray(card) ? (card as RuleCardLogEntry[]) : []), ...edits].sort((a, b) =>
    a.at.localeCompare(b.at),
  );

/** Each org entry's log, oldest first: one entry per edit that replaced its text, by whoever wrote the new text. */
async function orgLogOf(entryIds: string[]): Promise<Map<string, RuleCardLogEntry[]>> {
  const out = new Map<string, RuleCardLogEntry[]>();
  if (entryIds.length === 0) return out;
  const rows = await db
    .select({
      entryId: orgKnowledgeEntryRevisions.entryId,
      by: orgKnowledgeEntryRevisions.replacedBy,
      at: orgKnowledgeEntryRevisions.replacedAt,
    })
    .from(orgKnowledgeEntryRevisions)
    .where(inArray(orgKnowledgeEntryRevisions.entryId, entryIds))
    .orderBy(asc(orgKnowledgeEntryRevisions.replacedAt));
  for (const r of rows) {
    const list = out.get(r.entryId) ?? [];
    list.push({
      at: r.at.toISOString(),
      by: r.by ?? 'unknown',
      agency: 'human',
      change: 'text changed',
      why: null,
    });
    out.set(r.entryId, list);
  }
  return out;
}

/**
 * Every rule applied to the project: its own live rules with the card, owner and log each holds, and
 * the org's always-injected rulings (`org-knowledge.ts:orgAlwaysInjectOf`, the read the prompt's rules
 * block composes from), less one the project holds under the same slug, which takes its place as it
 * does in the prompt. An org ruling's card and owner are the ones it holds at the org layer; with none it
 * is owned by the org and unheld (`orgRulingCardRefusal` keeps a project write from copying it).
 */
export async function readLedgerRules(projectId: string): Promise<LedgerRule[]> {
  const [rows, org, held] = await Promise.all([
    db
      .select({
        id: knowledgeEntries.id,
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
  const edits = await projectEditsOf(rows.map((r) => r.id));
  const own: LedgerRule[] = rows.map((r) => ({
    slug: r.slug,
    title: r.title,
    card: r.card,
    origin: 'project',
    owner: heldCardOf(r)?.owner ?? null,
    log: mergedLog(r.log, edits.get(r.id)),
    logNote: PROJECT_LOG_NOTE,
  }));
  const kept = await orgLogOf(org.map((r) => r.id));
  const ofOrg: LedgerRule[] = org
    .filter((r) => !taken.has(r.slug))
    .map((r) => ({
      slug: r.slug,
      title: r.title,
      card: r.card,
      origin: 'org',
      owner: heldCardOf({ card: r.card })?.owner ?? 'the org',
      log: mergedLog(r.log, kept.get(r.id)),
      logNote: ORG_LOG_NOTE,
    }));
  return [...own, ...ofOrg];
}

/** The ledger as it is served: every rule with where it is held, its level (`none` without a card), its owner and its log. */
export async function readRuleLedger(projectId: string): Promise<RuleLedgerEntry[]> {
  return (await readLedgerRules(projectId))
    .map(ledgerEntryOf)
    .sort((a, b) => a.slug.localeCompare(b.slug));
}

/** The ledger check over a project: red, naming each rule, while any holds no card. */
export async function readRuleLedgerCheck(projectId: string): Promise<RuleLedgerCheck> {
  return ruleLedgerCheck(await readLedgerRules(projectId));
}

/**
 * The projects the ledger check has something to read in (ISS-1539): one with a live rule of its own, or
 * one in an org holding an always-injected ruling, which reaches each of its projects. Independent of
 * whether the project has a user room: the daily run's room visit leaves out one with only an
 * `operations` room, and that project holds the rules.
 */
export async function projectsHoldingRules(): Promise<string[]> {
  const [own, ofOrg] = await Promise.all([
    db
      .selectDistinct({ projectId: knowledgeEntries.projectId })
      .from(knowledgeEntries)
      .where(and(eq(knowledgeEntries.kind, 'rule'), isNull(knowledgeEntries.archivedAt))),
    db
      .selectDistinct({ projectId: projects.id })
      .from(projects)
      .innerJoin(orgKnowledgeEntries, eq(orgKnowledgeEntries.orgId, projects.orgId))
      .where(eq(orgKnowledgeEntries.injection, 'always')),
  ]);
  return [...new Set([...own.map((r) => r.projectId), ...ofOrg.map((r) => r.projectId)])];
}
