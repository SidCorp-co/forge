// An organisation's own knowledge (ISS-861): a ruling written once reaches every project of the org.
// The org's always-on entries are carried into each project's prompt ahead of the project's own, and
// a project entry under the same slug takes the org's place (`service.ts:selectAlwaysInjectFromKnowledge`).
// Read and written at `/api/orgs/:orgId/knowledge/:slug` by an org admin.

import type { OrgKnowledgeEntry, OrgKnowledgeWrite } from '@forge/contracts/org-knowledge';
import { parseRuleCard } from '@forge/contracts/rule-card';
import { and, asc, eq, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { knowledgeEntries, orgKnowledgeEntries, projects } from '../db/schema.js';
import { provenanceOf, provenanceRefusal } from './provenance.js';
import { recheckDueOf } from './recheck.js';
import { cardChange, ruleCardRefusal } from './rule-ledger.js';
import { recheckForRules } from './upsert.js';

type Row = typeof orgKnowledgeEntries.$inferSelect;

const cardOf = (metadata: unknown) => {
  const m = (metadata ?? {}) as { ruleCard?: unknown; ruleCardLog?: unknown[] };
  return m.ruleCard ? { ruleCard: m.ruleCard, ruleCardLog: m.ruleCardLog ?? [] } : {};
};

const viewOf = (r: Row): OrgKnowledgeEntry => ({
  ...cardOf(r.metadata),
  orgId: r.orgId,
  slug: r.slug,
  title: r.title,
  body: r.body,
  injection: r.injection,
  orderIndex: r.orderIndex,
  source: r.source,
  scope: r.scope,
  recheckWhen: r.recheckWhen,
  recheckDue: recheckDueOf(r.recheckDue),
  updatedBy: r.updatedBy,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** Every entry the org holds, in their order. */
export async function orgKnowledgeOf(orgId: string): Promise<OrgKnowledgeEntry[]> {
  const rows = await db
    .select()
    .from(orgKnowledgeEntries)
    .where(eq(orgKnowledgeEntries.orgId, orgId))
    .orderBy(asc(orgKnowledgeEntries.orderIndex), asc(orgKnowledgeEntries.slug));
  return rows.map(viewOf);
}

/** The org's entry under `slug`, or null where it holds none. */
export async function orgKnowledgeEntryOf(
  orgId: string,
  slug: string,
): Promise<OrgKnowledgeEntry | null> {
  const [row] = await db
    .select()
    .from(orgKnowledgeEntries)
    .where(and(eq(orgKnowledgeEntries.orgId, orgId), eq(orgKnowledgeEntries.slug, slug)))
    .limit(1);
  return row ? viewOf(row) : null;
}

/**
 * Create or replace the org's entry under `slug`, written by `userId`. Every org entry is a ruling or
 * a guide, so each owes what it rests on, where it applies and when it needs re-checking, refused
 * `KNOWLEDGE_PROVENANCE_MISSING` by name where one is left out (ISS-1064).
 */
export async function writeOrgKnowledge(
  orgId: string,
  slug: string,
  write: OrgKnowledgeWrite,
  userId: string,
): Promise<OrgKnowledgeEntry> {
  const unsourced = provenanceRefusal(`org entry \`${slug}\``, write);
  if (unsourced) throw unsourced;
  const badCard = ruleCardRefusal({
    kind: write.injection === 'always' ? 'rule' : 'guide',
    slug,
    ruleCard: write.ruleCard,
  });
  if (badCard) throw badCard;
  const now = new Date();
  const carded = await orgCardOf(orgId, slug, write, userId, now);
  const { title, body, injection, orderIndex } = write;
  // a rewrite answers any re-check flagged on the entry
  const fields = { title, body, injection, orderIndex, ...provenanceOf(write), recheckDue: null };
  const [row] = await db
    .insert(orgKnowledgeEntries)
    .values({ orgId, slug, ...fields, ...carded, updatedBy: userId, updatedAt: now })
    .onConflictDoUpdate({
      target: [orgKnowledgeEntries.orgId, orgKnowledgeEntries.slug],
      // a rewrite sending no card writes no metadata, so the ruling keeps its card and log
      set: { ...fields, ...carded, updatedBy: userId, updatedAt: now },
    })
    .returning();
  if (!row) throw new Error('org knowledge: the upsert returned no row');
  // a ruling's rewrite flags what names it in every project of the org (REQ-89 BC-5)
  const inOrg = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.orgId, orgId));
  await recheckForRules(inOrg.map((p) => ({ projectId: p.id, slug })));
  return viewOf(row);
}

/** The metadata column a write sending a card stores; nothing where it sends none. */
async function orgCardOf(
  orgId: string,
  slug: string,
  write: OrgKnowledgeWrite,
  userId: string,
  now: Date,
) {
  if (write.ruleCard === undefined) return {};
  const parsed = parseRuleCard(write.ruleCard);
  if (!parsed.ok) throw new Error(`org knowledge: ${slug} card was not judged before the write`);
  const [stored] = await db
    .select({ metadata: orgKnowledgeEntries.metadata })
    .from(orgKnowledgeEntries)
    .where(and(eq(orgKnowledgeEntries.orgId, orgId), eq(orgKnowledgeEntries.slug, slug)));
  const before = (stored?.metadata ?? {}) as Record<string, unknown>;
  const writer = { userId, agency: 'human' as const };
  return { metadata: { ...before, ...cardChange(before, parsed.card, write, writer, now) } };
}

/** Remove the org's entry under `slug`; false where it held none. */
export async function deleteOrgKnowledge(orgId: string, slug: string): Promise<boolean> {
  const removed = await db
    .delete(orgKnowledgeEntries)
    .where(and(eq(orgKnowledgeEntries.orgId, orgId), eq(orgKnowledgeEntries.slug, slug)))
    .returning({ slug: orgKnowledgeEntries.slug });
  return removed.length > 0;
}

/** The always-on entries of the org `projectId` belongs to, in their order; none where it has no org. */
export async function orgAlwaysInjectOf(
  projectId: string,
): Promise<
  { id: string; slug: string; title: string; body: string; card: unknown; log: unknown }[]
> {
  return db
    .select({
      card: sql<unknown>`${orgKnowledgeEntries.metadata}->'ruleCard'`,
      log: sql<unknown>`${orgKnowledgeEntries.metadata}->'ruleCardLog'`,
      id: orgKnowledgeEntries.id,
      slug: orgKnowledgeEntries.slug,
      title: orgKnowledgeEntries.title,
      body: orgKnowledgeEntries.body,
    })
    .from(orgKnowledgeEntries)
    .innerJoin(projects, eq(projects.orgId, orgKnowledgeEntries.orgId))
    .where(and(eq(projects.id, projectId), eq(orgKnowledgeEntries.injection, 'always')))
    .orderBy(asc(orgKnowledgeEntries.orderIndex), asc(orgKnowledgeEntries.slug));
}

/**
 * The slugs of the on-demand entries of the org `projectId` belongs to, in their order, less any the
 * project holds under the same slug, which takes the org's place (ISS-867). A prompt's guide index
 * names them, and the project's own knowledge door reads one (`service.ts:getKnowledgeEntry`).
 */
export async function orgOnDemandSlugsOf(projectId: string): Promise<string[]> {
  const held = db
    .select({ slug: knowledgeEntries.slug })
    .from(knowledgeEntries)
    .where(eq(knowledgeEntries.projectId, projectId));
  const rows = await db
    .select({ slug: orgKnowledgeEntries.slug })
    .from(orgKnowledgeEntries)
    .innerJoin(projects, eq(projects.orgId, orgKnowledgeEntries.orgId))
    .where(
      and(
        eq(projects.id, projectId),
        eq(orgKnowledgeEntries.injection, 'on_demand'),
        notInArray(orgKnowledgeEntries.slug, held),
      ),
    )
    .orderBy(asc(orgKnowledgeEntries.orderIndex), asc(orgKnowledgeEntries.slug));
  return rows.map((r) => r.slug);
}

/** What each on-demand entry of the org `projectId` belongs to rests on, by slug (ISS-1064). */
export async function orgOnDemandSourcesOf(
  projectId: string,
): Promise<Record<string, string | null>> {
  const rows = await db
    .select({ slug: orgKnowledgeEntries.slug, source: orgKnowledgeEntries.source })
    .from(orgKnowledgeEntries)
    .innerJoin(projects, eq(projects.orgId, orgKnowledgeEntries.orgId))
    .where(and(eq(projects.id, projectId), eq(orgKnowledgeEntries.injection, 'on_demand')));
  return Object.fromEntries(rows.map((r) => [r.slug, r.source]));
}

/** The entry under `slug` of the org `projectId` belongs to, or null where it holds none. */
export async function orgEntryForProject(projectId: string, slug: string): Promise<Row | null> {
  const [row] = await db
    .select({ entry: orgKnowledgeEntries })
    .from(orgKnowledgeEntries)
    .innerJoin(projects, eq(projects.orgId, orgKnowledgeEntries.orgId))
    .where(and(eq(projects.id, projectId), eq(orgKnowledgeEntries.slug, slug)))
    .limit(1);
  return row?.entry ?? null;
}

/** When the entry under `slug` of the org `projectId` belongs to was written first; null where none. */
export async function orgKnowledgeCreatedAt(projectId: string, slug: string): Promise<Date | null> {
  return (await orgEntryForProject(projectId, slug))?.createdAt ?? null;
}
