// A mark recorded before marks named `criteria` claims every criterion live at it, until a newer mark or a reopen.

import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { ADDED_AFTER_LANDING } from './criteria/late-add.js';
import { listCriteria } from './criteria/store.js';
import { TRACED_AFTER_LANDING } from './criteria/tie.js';
import { issueDisplayIds } from './display-ids.js';
import { MARK_RECORD } from './mark-trail.js';

export interface UnjudgedReading {
  unjudged: number[];
  unbuilt: number[];
}

const RANGE_MAX = 200;

export function criteriaNamedIn(subjects: readonly string[], key: string): Set<number> {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = new RegExp(`(?<![\\w-])${escaped}((?:[ ,]+c\\d+(?:-c?\\d+)?)+)(?![\\w-])`, 'g');
  const out = new Set<number>();
  for (const subject of subjects) {
    for (const m of subject.matchAll(named)) {
      for (const t of (m[1] ?? '').matchAll(/c(\d+)(?:-c?(\d+))?/g)) {
        const from = Number(t[1]);
        const to = t[2] ? Number(t[2]) : from;
        if (to < from || to - from > RANGE_MAX) continue;
        for (let n = from; n <= to; n++) out.add(n);
      }
    }
  }
  return out;
}

async function rangeSubjectsOf(
  executor: Pick<Tx, 'execute'>,
  runId: string | null,
): Promise<string[]> {
  if (!runId) return [];
  const rows = (await executor.execute(sql`
    SELECT c ->> 'subject' AS subject
      FROM pipeline_runs r,
           jsonb_array_elements(CASE WHEN jsonb_typeof(r.metadata -> 'range' -> 'commits') = 'array'
                                     THEN r.metadata -> 'range' -> 'commits' ELSE '[]'::jsonb END) c
     WHERE r.id = ${runId}::uuid`)) as unknown as Array<{ subject: string | null }>;
  return rows.flatMap((r) => (r.subject ? [r.subject] : []));
}

export async function unjudgedAtRelease(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
  runId: string | null,
): Promise<UnjudgedReading> {
  const open = (await listCriteria(executor, issueId)).filter((c) => !c.latest);
  if (open.length === 0) return { unjudged: [], unbuilt: [] };
  const claimed = (await executor.execute(sql`
    WITH marks AS (
      SELECT a.created_at AS at, a.payload -> 'criteria' AS named FROM activity_log a
       WHERE a.issue_id = ${issueId}::uuid AND a.action = ${MARK_RECORD}
    ),
    newest AS (SELECT at, named FROM marks ORDER BY at DESC LIMIT 1),
    legacy AS (
      SELECT b.at FROM (
        SELECT greatest((SELECT at FROM newest),
                        (SELECT i.merged_at FROM issues i WHERE i.id = ${issueId}::uuid)) AS at
         WHERE NOT EXISTS (SELECT 1 FROM newest WHERE named IS NOT NULL)) b
       WHERE NOT EXISTS (SELECT 1 FROM kernel_transitions t
                          WHERE t.entity = 'issue' AND t.entity_id = ${issueId}::uuid
                            AND t.to_status = 'reopen' AND t.created_at > b.at)
    ),
    claims AS (
      SELECT at, NULL::jsonb AS named FROM legacy
      UNION ALL
      SELECT max(a.created_at), NULL FROM activity_log a
       WHERE a.issue_id = ${issueId}::uuid AND a.action = ${ADDED_AFTER_LANDING}
      UNION ALL
      SELECT at, named FROM marks WHERE jsonb_typeof(named) = 'array'
    )
    SELECT c.n FROM issue_criteria c
     WHERE c.issue_id = ${issueId}::uuid AND c.retired_at IS NULL
       AND (EXISTS (SELECT 1 FROM claims k, issue_criteria r
                     WHERE (k.named IS NULL OR k.named @> to_jsonb(c.n))
                       AND r.issue_id = c.issue_id AND r.n = c.n AND r.created_at <= k.at
                       AND (r.id = c.id OR (r.retired_at IS NOT NULL
                            AND r.moved_to_criterion_id IS NULL AND r.moved_to_requirement_id IS NULL)))
         OR EXISTS (SELECT 1 FROM activity_log a
                     WHERE a.issue_id = c.issue_id AND a.action = ${TRACED_AFTER_LANDING}
                       AND a.payload ->> 'criterionId' = c.id::text))`)) as unknown as Array<{
    n: number;
  }>;
  const marked = new Set(claimed.map((r) => Number(r.n)));
  const unmarked = open.filter((c) => !marked.has(c.n));
  const key = unmarked.length > 0 ? (await issueDisplayIds([issueId])).get(issueId) : undefined;
  const named = key
    ? criteriaNamedIn(await rangeSubjectsOf(executor, runId), key)
    : new Set<number>();
  const unbuilt = unmarked.filter((c) => !named.has(c.n)).map((c) => c.n);
  const held = new Set(unbuilt);
  return { unjudged: open.filter((c) => !held.has(c.n)).map((c) => c.n), unbuilt };
}
