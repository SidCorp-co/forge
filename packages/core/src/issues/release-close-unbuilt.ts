// Which of an issue's unjudged criteria a release may close (ISS-2383). An open criterion with no
// verdict is judged after the ship (REQ-45 BC-2), but only where its work landed: 0.4.0-dev.1190
// closed eight umbrella issues whose later criteria were added after their last landing and never
// built. No record names the criteria a landing built, so a criterion is claimed by what the tracker
// already holds: a mark (any round's, stamped or not) or a stamped landing made once it was live, an
// add after landing (`late-add.ts`, `tie.ts` with `deliveredIn`), or a commit on the release's kept
// range whose subject names it (`ISS-12 c3 c4`). One none of these claims is unbuilt.

import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { ADDED_AFTER_LANDING } from './criteria/late-add.js';
import { listCriteria } from './criteria/store.js';
import { TRACED_AFTER_LANDING } from './criteria/tie.js';
import { issueDisplayIds } from './display-ids.js';
import { MARK_RECORD } from './mark-trail.js';

/** The unjudged live criteria a release carries: those a landing claims, and those none does. */
export interface UnjudgedReading {
  unjudged: number[];
  unbuilt: number[];
}

/** The widest `cN-M` a subject is read as naming; a wider one is a typo, never a claim. */
const RANGE_MAX = 200;

/**
 * The criteria of `key` the subjects name: `key` followed by `c3`, `c3 c4`, `c3, c4` or `c3-5`.
 * Another key sharing its prefix (`ISS-12` in `ISS-123`) names none of them.
 */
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

/** The subjects of the commits a release run's kept range holds; none where it kept no commits. */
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

/**
 * The issue's live criteria with no verdict, split by whether a landing claims them. A criterion keeps
 * its claim through a refresh that re-adds it under its number (`tie.ts`): any row of that number not
 * moved out, live when the issue last landed, claims it.
 */
export async function unjudgedAtRelease(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
  runId: string | null,
): Promise<UnjudgedReading> {
  const open = (await listCriteria(executor, issueId)).filter((c) => !c.latest);
  if (open.length === 0) return { unjudged: [], unbuilt: [] };
  const claimed = (await executor.execute(sql`
    WITH landed AS (
      SELECT greatest(
        (SELECT max(a.created_at) FROM activity_log a
          WHERE a.issue_id = ${issueId}::uuid AND a.action IN (${MARK_RECORD}, ${ADDED_AFTER_LANDING})),
        (SELECT i.merged_at FROM issues i WHERE i.id = ${issueId}::uuid)) AS at
    )
    SELECT c.n FROM issue_criteria c, landed
     WHERE c.issue_id = ${issueId}::uuid AND c.retired_at IS NULL
       AND (EXISTS (SELECT 1 FROM issue_criteria r
                     WHERE r.issue_id = c.issue_id AND r.n = c.n AND r.created_at <= landed.at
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
