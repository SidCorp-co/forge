// The latest real reopen of an issue, and whether anything landed since (ISS-2093 c10, ruled
// 2026-12-27). A reopen rejects the build the earlier verdicts judged, so where nothing has landed
// since, no earlier pass proves a criterion: a close then needs a pass recorded after the reopen.
// A reopen followed by a new landing keeps the ISS-1638 rule (no verdict never holds).

import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';

export interface ReopenStanding {
  /** The latest reopen from a landed status that was not undone or routed back; null where none. */
  reopenedAt: Date | null;
  /** The merge mark is dated after that reopen. */
  landedSince: boolean;
}

export async function standingReopenOf(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
): Promise<ReopenStanding> {
  const [row] = (await executor.execute(sql`
    SELECT r.at, (i.merged_at IS NOT NULL AND i.merged_at > r.at) AS landed_since
      FROM issues i
      JOIN LATERAL (
        SELECT max(t.created_at) AS at FROM kernel_transitions t
         WHERE t.entity = 'issue' AND t.entity_id = i.id AND t.to_status = 'reopen'
           AND t.from_status IN ('awaiting_release', 'closed')
           AND NOT COALESCE((
                 SELECT u.from_status = 'reopen' FROM kernel_transitions u
                  WHERE u.entity = 'issue' AND u.entity_id = t.entity_id
                    AND u.to_status IN ('awaiting_release', 'closed')
                    AND u.created_at > t.created_at
                  ORDER BY u.created_at, u.id LIMIT 1), false)
      ) r ON true
     WHERE i.id = ${issueId}::uuid`)) as unknown as Array<{
    at: Date | string | null;
    landed_since: boolean | null;
  }>;
  return row?.at
    ? { reopenedAt: new Date(row.at), landedSince: row.landed_since === true }
    : { reopenedAt: null, landedSince: false };
}
