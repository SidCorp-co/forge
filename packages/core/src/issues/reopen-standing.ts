// ISS-2093 c34/c35: a verdict at or before the reopen is stale only where the mark is dated after it.

import { type SQL, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';

export interface ReopenStanding {
  reopenedAt: Date | null;
  landedSince: boolean;
}

export const standingReopenAtSql = (i: SQL): SQL => sql`(
  SELECT max(t.created_at) FROM kernel_transitions t
   WHERE t.entity = 'issue' AND t.entity_id = ${i}.id AND t.to_status = 'reopen'
     AND t.from_status IN ('awaiting_release', 'closed')
     AND NOT COALESCE((
           SELECT u.from_status = 'reopen' FROM kernel_transitions u
            WHERE u.entity = 'issue' AND u.entity_id = t.entity_id
              AND u.to_status IN ('awaiting_release', 'closed')
              AND u.created_at > t.created_at
            ORDER BY u.created_at, u.id LIMIT 1), false))`;

export async function standingReopenOf(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
): Promise<ReopenStanding> {
  const [row] = (await executor.execute(sql`
    SELECT r.at, (i.merged_at IS NOT NULL AND i.merged_at > r.at) AS landed_since
      FROM issues i
      CROSS JOIN LATERAL (SELECT ${standingReopenAtSql(sql`i`)} AS at) r
     WHERE i.id = ${issueId}::uuid`)) as unknown as Array<{
    at: Date | string | null;
    landed_since: boolean | null;
  }>;
  return row?.at
    ? { reopenedAt: new Date(row.at), landedSince: row.landed_since === true }
    : { reopenedAt: null, landedSince: false };
}

export function standsAcrossReopen(
  standing: ReopenStanding,
  at: Date | string | null | undefined,
): boolean {
  if (standing.reopenedAt === null || !standing.landedSince) return true;
  return new Date(at ?? 0).getTime() > standing.reopenedAt.getTime();
}

export const standsAcrossReopenSql = (i: SQL, at: SQL): SQL => sql`(
  SELECT r.at IS NULL OR ${i}.merged_at IS NULL OR ${i}.merged_at <= r.at
      OR coalesce(date_trunc('milliseconds', ${at}) > date_trunc('milliseconds', r.at), false)
    FROM (SELECT ${standingReopenAtSql(i)} AS at) r)`;
