// The cases a project's master owes a look (ISS-1536 phase 3): a case waiting on its master seat, or on
// a peer-master seat acting for this project, and an open case whose follow-up time has come, which
// the project's master holds. Read by the master's box sweep (`masters/owed-cases.ts`); it writes nothing.

import { and, asc, eq, isNotNull, lte, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';

export interface CaseOwedRow {
  id: string;
  /** The project the case belongs to: this master's, or the one whose case waits on it as a peer. */
  projectId: string;
  title: string;
  why: 'waiting' | 'follow_up';
  /** Whether a follow-up time already past is on it. */
  due: boolean;
  /** The number of the last message, which moves the master's digest when the case does. */
  messages: number;
  sinceMs: number;
}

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
      ),
    )
    .orderBy(asc(cases.updatedAt), asc(cases.id));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    title: r.title,
    why: r.state === 'waiting' ? 'waiting' : 'follow_up',
    due: r.followUpAt !== null && r.followUpAt <= now,
    messages: r.lastSeq,
    sinceMs: Math.max(0, now.getTime() - r.updatedAt.getTime()),
  }));
}
