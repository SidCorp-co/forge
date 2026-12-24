import type { FindHit, FindOpened } from '@forge/contracts/find';
import { and, inArray, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { comments } from '../db/schema.js';
import {
  dataPolicyOf,
  type EgressReader,
  egressAt,
  egressRefused,
  isProviderBound,
} from '../lib/data-egress.js';
import { findHitAt, findSurfaceOf } from './egress-surface.js';

async function feedbackDecisionIds(
  hits: readonly Pick<FindHit, 'id' | 'type' | 'ref'>[],
): Promise<Set<string>> {
  const refs = hits.filter((h) => h.type === 'decision').map((h) => h.ref);
  if (refs.length === 0) return new Set();
  const rows = await db
    .select({ id: comments.id })
    .from(comments)
    .where(and(inArray(comments.id, refs), isNotNull(comments.feedbackId)));
  return new Set(rows.map((r) => r.id));
}

/** A find's hits for a reader: a provider-bound reader reads them through the one egress rule, a person whole. */
export async function egressFindHits<H extends FindHit>(
  reader: EgressReader,
  projectId: string,
  hits: readonly H[],
): Promise<H[]> {
  if (!isProviderBound(reader)) return [...hits];
  const [level, onFeedback] = await Promise.all([
    dataPolicyOf(projectId),
    feedbackDecisionIds(hits),
  ]);
  return hits.map((h) => findHitAt(level, h, onFeedback.has(h.ref)));
}

export async function egressFindOpened(
  reader: EgressReader,
  projectId: string,
  opened: FindOpened,
): Promise<FindOpened> {
  if (!isProviderBound(reader)) return opened;
  const [level, onFeedback] = await Promise.all([
    dataPolicyOf(projectId),
    feedbackDecisionIds([opened.hit]),
  ]);
  const surface = findSurfaceOf(opened.hit.type, onFeedback.has(opened.hit.ref));
  const out = egressAt(
    level,
    surface,
    { title: opened.hit.title, excerpt: opened.hit.excerpt, text: opened.text },
    opened.hit.type,
  );
  if (!out.ok) throw egressRefused(out.refusal);
  return {
    ...opened,
    hit: { ...opened.hit, title: out.value.title, excerpt: out.value.excerpt },
    text: out.value.text,
  };
}
