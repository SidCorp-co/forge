import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { waitingForReleaseSql } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { advanceSweep, type SweepPosition, sweepWindow } from '../pipeline/index.js';

const CANDIDATE_CURSOR_KEY = 'release-sweep';
const CANDIDATE_PAGE_LIMIT = 200;

interface CandidateRow {
  id: string;
  project_id: string;
  cursor_ts: string;
}

export async function candidateProjectIds(now: Date): Promise<string[]> {
  const window = sweepWindow(CANDIDATE_CURSOR_KEY, now.toISOString());
  const after = window.after;
  const resume = after
    ? sql`AND (i.updated_at, i.id) > (${after.ts}::timestamptz, ${after.id}::uuid)`
    : sql``;

  const rows = (await db.execute(sql`
    SELECT i.id, i.project_id, i.updated_at::text AS cursor_ts
      FROM issues i
     WHERE ${waitingForReleaseSql(sql`i`)}
       AND i.release_batch_run_id IS NULL
       AND i.updated_at <= ${window.until}::timestamptz
       ${resume}
     ORDER BY i.updated_at ASC, i.id ASC
     LIMIT ${CANDIDATE_PAGE_LIMIT}
  `)) as unknown as CandidateRow[];

  const filled = rows.length === CANDIDATE_PAGE_LIMIT;
  const lastRow = rows.at(-1);
  const last: SweepPosition | null = lastRow ? { ts: lastRow.cursor_ts, id: lastRow.id } : null;
  advanceSweep(CANDIDATE_CURSOR_KEY, window, last, filled);
  if (filled) {
    logger.warn(
      { limit: CANDIDATE_PAGE_LIMIT, resumesAfter: last?.ts ?? null },
      'release-sweep: the candidate scan filled its page — the rest is read on later ticks',
    );
  }

  return [...new Set(rows.map((r) => r.project_id))];
}
