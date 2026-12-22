// The last stale-issue digest a project was sent, read from the record so a restart forgets nothing (ISS-2072).

import { and, desc, eq, like } from 'drizzle-orm';
import { db } from '../db/client.js';
import { notifications } from '../db/schema.js';

/** When the project's newest `stale-issue:` digest was recorded, else null. */
export async function lastStaleDigestAt(projectId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: notifications.createdAt })
    .from(notifications)
    .where(
      and(
        eq(notifications.projectId, projectId),
        like(notifications.dedupeKey, `stale-issue:${projectId}:%`),
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(1);
  return row?.at ?? null;
}
