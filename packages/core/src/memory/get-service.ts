import {
  MEMORY_AUTHORED_SOURCES,
  MEMORY_REVISIONS_SHOWN,
  type MemoryRefusalCode,
} from '@forge/contracts/memory';
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { memories, memorySources } from '../db/schema.js';
import { refuser } from '../lib/refusal.js';
import { memoryOfLiveIssue } from './live-issue.js';
import { runMemoryRevisions } from './revisions-service.js';

/**
 * Direct (non-semantic) memory query, behind REST `GET /api/memory`. Filters
 * on natural keys + JSONB `@>` containment.
 *
 * Does NOT check authorization — callers MUST verify project membership
 * before invoking.
 */

export const getMemoryInputSchema = z.object({
  projectId: z.uuid(),
  source: z.enum(memorySources).optional(),
  /** Exact match on natural-key sourceRef. Useful for "fetch this handoff". */
  sourceRef: z.string().trim().min(1).max(512).optional(),
  /**
   * JSONB containment filter: every key/value pair must exist in the row's
   * `metadata`. Supports strings, numbers, booleans. Example for handoff
   * lookup: `{ run_id: "<uuid>", step: "plan", attempt: 1 }`.
   */
  metadataFilter: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  /** Also answers rows decay archived and the rows of archived issues (ISS-1237). */
  includeArchived: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
  orderBy: z.enum(['createdAt', 'updatedAt', 'embeddedAt']).default('createdAt'),
  orderDir: z.enum(['asc', 'desc']).default('desc'),
});

type GetMemoryInput = z.infer<typeof getMemoryInputSchema>;

interface MemoryRow {
  id: string;
  projectId: string;
  source: string;
  sourceRef: string;
  textContent: string;
  metadata: unknown;
  embeddedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  /** Non-null on a soft-deleted row; only ever non-null under `includeArchived`. */
  archivedAt: Date | null;
}

interface GetMemoryResult {
  rows: MemoryRow[];
  total: number;
}

export async function runMemoryGet(input: GetMemoryInput): Promise<GetMemoryResult> {
  const conditions: SQL[] = [eq(memories.projectId, input.projectId)];
  if (!input.includeArchived) {
    conditions.push(isNull(memories.archivedAt), memoryOfLiveIssue(input.projectId));
  }
  // a listing reads curated memory; a mirror (issue, comment, job) is history, read by naming its source
  conditions.push(
    input.source
      ? eq(memories.source, input.source)
      : inArray(memories.source, [...MEMORY_AUTHORED_SOURCES]),
  );
  if (input.sourceRef) conditions.push(eq(memories.sourceRef, input.sourceRef));
  if (input.metadataFilter && Object.keys(input.metadataFilter).length > 0) {
    conditions.push(sql`${memories.metadata} @> ${JSON.stringify(input.metadataFilter)}::jsonb`);
  }
  const where = and(...conditions);

  const orderColumn =
    input.orderBy === 'updatedAt'
      ? memories.updatedAt
      : input.orderBy === 'embeddedAt'
        ? memories.embeddedAt
        : memories.createdAt;
  const orderFn = input.orderDir === 'asc' ? asc : desc;

  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(memories)
    .where(where);

  const rows = await db
    .select({
      id: memories.id,
      projectId: memories.projectId,
      source: memories.source,
      sourceRef: memories.sourceRef,
      textContent: memories.textContent,
      metadata: memories.metadata,
      embeddedAt: memories.embeddedAt,
      createdAt: memories.createdAt,
      updatedAt: memories.updatedAt,
      archivedAt: memories.archivedAt,
    })
    .from(memories)
    .where(where)
    .orderBy(orderFn(orderColumn), asc(memories.id))
    .limit(input.limit)
    .offset(input.offset);

  return { rows, total: Number(n) };
}

const refuse = refuser<MemoryRefusalCode>('MEMORY_REFUSED');

/**
 * One entry by its id (ISS-789), the read a write's answer points at. An id names its row whether
 * or not decay archived it (`archivedAt` says so); an id this project does not hold is refused by
 * name rather than answered empty.
 *
 * Does NOT check authorization — callers MUST verify project membership before invoking.
 */
/** One entry, with the bodies later writes replaced, newest first (ISS-2363). */
interface MemoryRowWithRevisions extends MemoryRow {
  revisions: { id: string; text: string; replacedAt: Date }[];
  /** How many revisions the entry has in all; `revisions` shows the newest `MEMORY_REVISIONS_SHOWN`. */
  revisionCount: number;
}

export async function runMemoryGetOne(
  projectId: string,
  memoryId: string,
): Promise<MemoryRowWithRevisions> {
  const [row] = await db
    .select({
      id: memories.id,
      projectId: memories.projectId,
      source: memories.source,
      sourceRef: memories.sourceRef,
      textContent: memories.textContent,
      metadata: memories.metadata,
      embeddedAt: memories.embeddedAt,
      createdAt: memories.createdAt,
      updatedAt: memories.updatedAt,
      archivedAt: memories.archivedAt,
    })
    .from(memories)
    .where(and(eq(memories.id, memoryId), eq(memories.projectId, projectId)))
    .limit(1);
  if (!row) {
    throw refuse(
      'MEMORY_NOT_FOUND',
      `no memory ${memoryId} in this project; find one at GET /api/memory?projectId=&source=&sourceRef=`,
      '/memoryId',
    );
  }
  const kept = await runMemoryRevisions({
    projectId,
    memoryId,
    limit: MEMORY_REVISIONS_SHOWN,
    offset: 0,
  });
  return {
    ...row,
    revisions: kept.rows.map((r) => ({ id: r.id, text: r.textContent, replacedAt: r.replacedAt })),
    revisionCount: kept.total,
  };
}
