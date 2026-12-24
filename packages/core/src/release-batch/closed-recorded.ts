// ISS-2132: a closed issue a shipped release records is never cut again by the automatic release,
// unless it was reopened after that release; the sweep names it held instead of filtering it silently.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import { closedRecordedSql } from '../issues/index.js';
import type { ReleaseHold } from './hold.js';

export const CLOSED_RECORDED_HOLD: ReleaseHold = {
  code: 'RELEASE_SWEEP_CLOSED_RECORDED',
  reason:
    'This issue is closed and a shipped release records it, and it was not reopened after that ' +
    'release, so the automatic release does not cut it again. Reopen it if it needs more work; ' +
    'otherwise it needs nothing.',
  owes: 'agent',
  waitingFor: 'a reopen, if the issue needs more work',
};

/** The ids among `issueIds` that are closed and recorded in a shipped release, not reopened since. */
export async function closedRecordedOf(issueIds: readonly string[]): Promise<Set<string>> {
  if (issueIds.length === 0) return new Set();
  const found = (await db.execute(sql`
    SELECT i.id::text AS id FROM issues i
     WHERE i.id = ANY(${uuidArray(issueIds)})
       AND i.status = 'closed'
       AND ${closedRecordedSql(sql`i.id::text`, sql`i.project_id`)}`)) as unknown as Array<{
    id: string;
  }>;
  return new Set(found.map((r) => r.id));
}
