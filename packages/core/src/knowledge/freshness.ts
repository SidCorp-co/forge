// How fresh a project's stored sources are (ISS-1543, REQ-117 BC-8). A reference, guide, workflow or
// rule carries anchors (`anchorsOf` over its `source` and `recheckWhen`, and the code anchors it is
// `anchored_at`); a lesson carries one `anchor`. A change meeting an anchor already marks the source
// stale (`recheck.ts:flagKnowledgeForChange`, `lessons/anchors.ts`); this reads those marks and
// measures them per project, with no store of its own: stale sources and their age, sources with no
// anchor (which no change can mark), and those still served while stale. Observe-only: it refuses
// and moves nothing. `verifiedAt` is kept on the entry's metadata by every write of the kinds that
// carry anchors, which is the re-check passing (`upsert.ts:baseRow`), and a rewrite clears the mark.

import {
  SOURCE_ANCHOR_RULE,
  SOURCE_FRESHNESS_RULE,
  SOURCE_USED_STALE_RULE,
  type SourceFreshness,
  type SourceFreshnessItem,
} from '@forge/contracts/knowledge';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { knowledgeEntries } from '../db/schema.js';
import { lessons } from '../db/schema-lessons.js';
import { runUsesSince } from '../run-context/index.js';
import { lessonEntrySlug } from './lesson-entries.js';
import { anchorsByEntry } from './module-fields.js';
import { owesProvenance } from './provenance.js';
import { anchorsOf, recheckDueOf } from './recheck.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The entry's last confirmation, as its metadata keeps it; null where none was kept. */
export function verifiedAtOf(metadata: unknown): string | null {
  const v = (metadata as Record<string, unknown> | null)?.verifiedAt;
  return typeof v === 'string' ? v : null;
}

/** An entry as the measure reads it. */
export interface FreshnessEntry {
  slug: string;
  kind: string;
  source: string | null;
  recheckWhen: string | null;
  metadata: unknown;
  /** The code anchors it is `anchored_at` on the module map. */
  mapAnchors: readonly string[];
}

/** A lesson as the measure reads it. */
export interface FreshnessLesson {
  number: number;
  status: string;
  anchor: string | null;
  invalidAt: Date | null;
  invalidBy: string | null;
  approvedAt: Date | null;
}

const ageOf = (since: string | Date, now: Date) =>
  Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / DAY_MS));

const hasAnchor = (e: FreshnessEntry) => {
  const a = anchorsOf(e.source, e.recheckWhen);
  return (
    a.paths.length + a.routes.length + a.config.length + a.rules.length + e.mapAnchors.length > 0
  );
};

/** The measure over what a project holds, as a pure read: nothing here touches the store. */
export function freshnessOf(
  entries: readonly FreshnessEntry[],
  lessonRows: readonly FreshnessLesson[],
  now: Date,
  uses: ReadonlyMap<string, number> = new Map(),
): SourceFreshness {
  const items: SourceFreshnessItem[] = [];
  let unverified = 0;
  for (const e of entries) {
    const verifiedAt = verifiedAtOf(e.metadata);
    if (!verifiedAt) unverified++;
    const due = recheckDueOf((e.metadata as Record<string, unknown> | null)?.recheckDue);
    if (due) {
      items.push({
        ref: e.slug,
        store: 'knowledge',
        kind: e.kind,
        rule: SOURCE_FRESHNESS_RULE,
        matched: due.matched,
        by: due.by,
        since: due.since,
        ageDays: ageOf(due.since, now),
        servedWhileStale: e.kind === 'rule' || e.kind === 'glossary',
        usesWhileStale: uses.get(e.slug) ?? 0,
        verifiedAt,
      });
    } else if (!hasAnchor(e)) {
      items.push({
        ref: e.slug,
        store: 'knowledge',
        kind: e.kind,
        rule: SOURCE_ANCHOR_RULE,
        matched: [],
        by: null,
        since: null,
        ageDays: null,
        servedWhileStale: false,
        usesWhileStale: 0,
        verifiedAt,
      });
    }
  }
  for (const l of lessonRows) {
    if (l.invalidAt) {
      items.push({
        ref: `L-${l.number}`,
        store: 'lesson',
        kind: 'lesson',
        rule: SOURCE_FRESHNESS_RULE,
        matched: l.anchor ? [l.anchor] : [],
        by: l.invalidBy,
        since: l.invalidAt.toISOString(),
        ageDays: ageOf(l.invalidAt, now),
        servedWhileStale: false,
        usesWhileStale: uses.get(lessonEntrySlug(l.number)) ?? 0,
        verifiedAt: l.approvedAt ? l.approvedAt.toISOString() : null,
      });
    } else if (!l.anchor) {
      items.push({
        ref: `L-${l.number}`,
        store: 'lesson',
        kind: 'lesson',
        rule: SOURCE_ANCHOR_RULE,
        matched: [],
        by: null,
        since: null,
        ageDays: null,
        servedWhileStale: false,
        usesWhileStale: 0,
        verifiedAt: l.approvedAt ? l.approvedAt.toISOString() : null,
      });
    }
  }
  const stale = items.filter((i) => i.rule === SOURCE_FRESHNESS_RULE);
  const used = stale.filter((i) => i.usesWhileStale > 0);
  items.push(...used.map((i) => ({ ...i, rule: SOURCE_USED_STALE_RULE }) as const));
  const ages = stale.map((i) => i.ageDays ?? 0);
  return {
    asOf: now.toISOString(),
    sources: entries.length + lessonRows.length,
    stale: stale.length,
    servedWhileStale: stale.filter((i) => i.servedWhileStale).length,
    oldestStaleDays: ages.length > 0 ? Math.max(...ages) : null,
    usesWhileStale: used.reduce((n, i) => n + i.usesWhileStale, 0),
    withoutAnchor: items.filter((i) => i.rule === SOURCE_ANCHOR_RULE).length,
    unverified,
    items: items.sort(
      (a, b) => (b.ageDays ?? -1) - (a.ageDays ?? -1) || a.ref.localeCompare(b.ref),
    ),
  };
}

/** A project's stored sources, measured now. */
export async function readSourceFreshness(
  projectId: string,
  now: Date = new Date(),
): Promise<SourceFreshness> {
  const rows = await db
    .select({
      id: knowledgeEntries.id,
      slug: knowledgeEntries.slug,
      kind: knowledgeEntries.kind,
      source: knowledgeEntries.source,
      recheckWhen: knowledgeEntries.recheckWhen,
      metadata: knowledgeEntries.metadata,
    })
    .from(knowledgeEntries)
    .where(and(eq(knowledgeEntries.projectId, projectId), isNull(knowledgeEntries.archivedAt)));
  const anchors = await anchorsByEntry(projectId);
  const entries = rows
    .filter((r) => owesProvenance(r.kind) || r.kind === 'glossary')
    .map((r) => ({ ...r, mapAnchors: anchors.get(r.id) ?? [] }));
  const lessonRows = await db
    .select({
      number: lessons.number,
      status: lessons.status,
      anchor: lessons.anchor,
      invalidAt: lessons.invalidAt,
      invalidBy: lessons.invalidBy,
      approvedAt: lessons.approvedAt,
    })
    .from(lessons)
    .where(and(eq(lessons.projectId, projectId), inArray(lessons.status, ['approved', 'held'])));
  const staleSince = new Map<string, Date>();
  for (const e of entries) {
    const due = recheckDueOf((e.metadata as Record<string, unknown> | null)?.recheckDue);
    if (due) staleSince.set(e.slug, new Date(due.since));
  }
  for (const l of lessonRows)
    if (l.invalidAt) staleSince.set(lessonEntrySlug(l.number), l.invalidAt);
  return freshnessOf(entries, lessonRows, now, await runUsesSince(projectId, staleSince));
}
