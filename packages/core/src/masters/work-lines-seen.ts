// What core last composed for a project's master, by digest (ISS-1632): the box echoes the digest of
// the work its last nudge was about, and the delta since then is the lines now that the lines under
// that digest did not hold. Kept in `master_work_seen`, so a restart or a second process still knows
// them; only a digest never composed (or pruned) is an unknown delta, and the nudge then names the
// whole of what is owed, never less.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

/** How many digests a project keeps; the box echoes the last one, so a handful outlasts any pass. */
const KEEP = 20;

/** Records the lines a digest was composed over; returns how long ago the digest was first composed, in seconds. */
export async function rememberWorkLines(
  projectId: string,
  digest: string,
  lines: readonly string[],
): Promise<number> {
  const inserted = (await db.execute(sql`
    INSERT INTO master_work_seen (project_id, digest, lines)
    VALUES (${projectId}, ${digest}, ${JSON.stringify(lines)}::jsonb)
    ON CONFLICT (project_id, digest) DO NOTHING
    RETURNING 1 AS one
  `)) as unknown as unknown[];
  if (inserted.length > 0) {
    await db.execute(sql`
      DELETE FROM master_work_seen
       WHERE project_id = ${projectId}
         AND digest NOT IN (
           SELECT digest FROM master_work_seen WHERE project_id = ${projectId}
            ORDER BY first_seen_at DESC LIMIT ${KEEP})
    `);
  }
  const rows = (await db.execute(sql`
    SELECT extract(epoch FROM now() - first_seen_at) AS age FROM master_work_seen
     WHERE project_id = ${projectId} AND digest = ${digest}
  `)) as unknown as Array<{ age: string | number }>;
  return Math.max(0, Math.floor(Number(rows[0]?.age ?? 0)));
}

/** The lines the work held when it had `digest`, or null where core never composed it. */
export async function workLinesAt(
  projectId: string,
  digest: string,
): Promise<readonly string[] | null> {
  const rows = (await db.execute(sql`
    SELECT lines FROM master_work_seen WHERE project_id = ${projectId} AND digest = ${digest}
  `)) as unknown as Array<{ lines: string[] }>;
  return rows[0]?.lines ?? null;
}
