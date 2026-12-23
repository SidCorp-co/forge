// The last stale-issue digest a project was sent, read from the record so a restart forgets nothing (ISS-2072).

import { and, desc, eq, like } from 'drizzle-orm';
import { db } from '../db/client.js';
import { notifications } from '../db/schema.js';

export interface StaleDigestSent {
  at: Date;
  /** The digest's hash, the last part of its dedupe key: with it the same digest is handed again under the same key. */
  digest: string;
  lines: string[];
}

export const staleDigestKey = (projectId: string, digest: string) =>
  `stale-issue:${projectId}:${digest}`;

/** The project's newest `stale-issue:` digest, else null. */
export async function lastStaleDigest(projectId: string): Promise<StaleDigestSent | null> {
  const prefix = staleDigestKey(projectId, '');
  const [row] = await db
    .select({
      at: notifications.createdAt,
      key: notifications.dedupeKey,
      body: notifications.body,
    })
    .from(notifications)
    .where(and(eq(notifications.projectId, projectId), like(notifications.dedupeKey, `${prefix}%`)))
    .orderBy(desc(notifications.createdAt))
    .limit(1);
  return row
    ? {
        at: row.at,
        digest: (row.key ?? '').slice(prefix.length),
        lines: (row.body ?? '').split('\n').filter(Boolean),
      }
    : null;
}
