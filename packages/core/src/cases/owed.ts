// The cases a project's master owes a look (ISS-1536 phase 3): one waiting on its master or a peer-master seat for
// it, and one past a follow-up time it holds or waiting on a seat no wake reaches, past its time or unmoved a day
// with none (ISS-2283 c142, c141). Read by the master's box sweep (`masters/owed-cases.ts`); it writes nothing.
import { and, asc, eq, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';
import { WAKES_NOBODY } from './follow-up.js';

export interface CaseOwedRow {
  id: string;
  /** The project the case belongs to: this master's, or the one whose case waits on it as a peer. */
  projectId: string;
  title: string;
  why: 'waiting' | 'follow_up' | 'stalled';
  /** Whether a follow-up time already past is on it. */
  due: boolean;
  /** The number of the last message, which moves the master's digest when the case does. */
  messages: number;
  sinceMs: number;
}

export const STALLED_WAIT_MS = 24 * 3_600_000;

export async function casesOwedMaster(
  projectId: string,
  now: Date = new Date(),
): Promise<CaseOwedRow[]> {
  const rows = await db
    .select()
    .from(cases)
    .where(
      or(
        and(
          eq(cases.state, 'waiting'),
          eq(cases.waitingOnProjectId, projectId),
          or(eq(cases.waitingOnRole, 'master'), eq(cases.waitingOnRole, 'peer_master')),
        ),
        and(
          eq(cases.state, 'open'),
          eq(cases.projectId, projectId),
          isNotNull(cases.followUpAt),
          lte(cases.followUpAt, now),
        ),
        and(
          eq(cases.state, 'waiting'),
          eq(cases.projectId, projectId),
          inArray(cases.waitingOnRole, [...WAKES_NOBODY] as ('room_agent' | 'asker')[]),
          or(
            and(isNotNull(cases.followUpAt), lte(cases.followUpAt, now)),
            and(
              isNull(cases.followUpAt),
              lte(cases.updatedAt, new Date(now.getTime() - STALLED_WAIT_MS)),
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(cases.updatedAt), asc(cases.id));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    title: r.title,
    why: whyOwed(r, now),
    due: r.followUpAt !== null && r.followUpAt <= now,
    messages: r.lastSeq,
    sinceMs: Math.max(0, now.getTime() - r.updatedAt.getTime()),
  }));
}

function whyOwed(r: typeof cases.$inferSelect, now: Date): CaseOwedRow['why'] {
  if (r.state === 'waiting' && !WAKES_NOBODY.has(r.waitingOnRole ?? '')) return 'waiting';
  return r.state === 'waiting' && (r.followUpAt === null || r.followUpAt > now)
    ? 'stalled'
    : 'follow_up';
}
