import { type SQL, sql } from 'drizzle-orm';

/**
 * The issue `issueId` names left `closed` after `shippedAt` and did not come straight back from
 * `reopen` (ISS-760): the release that shipped at `shippedAt` carried work its reopen rejected.
 */
export function leftClosedAfterSql(issueId: SQL, shippedAt: SQL): SQL {
  return sql`EXISTS (
         SELECT 1 FROM kernel_transitions t
          WHERE t.entity = 'issue' AND t.entity_id = ${issueId}::uuid
            AND t.from_status = 'closed' AND t.created_at > ${shippedAt}
            AND NOT coalesce((
                  SELECT u.from_status = 'reopen' FROM kernel_transitions u
                   WHERE u.entity = 'issue' AND u.entity_id = t.entity_id
                     AND u.to_status IN ('awaiting_release', 'closed')
                     AND u.created_at > t.created_at
                   ORDER BY u.created_at, u.id LIMIT 1), false))`;
}
