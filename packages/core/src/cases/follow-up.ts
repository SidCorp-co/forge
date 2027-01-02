// A case's follow-up time wakes whoever holds the case, once (ISS-1536 phase 3, REQ-110). One timer
// (`timer-registry.ts: case-follow-up`) calls this each minute: it claims every unresolved case whose
// time is due and has not yet woken anyone, in one statement, and writes the wake as an outbox event in
// the same transaction, so a due time wakes one time however many sweeps see it, and a crash after the
// claim loses no wake. A new follow-up time clears the claim (`service.ts`), so it can wake again.

import { and, isNull, lte, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';
import { holderOf } from './rules.js';
import { emitSeatWoken } from './service.js';

/** The seats a wake reaches nobody for (ISS-2283 c142): their case's follow-up wakes its project's master instead. */
export const WAKES_NOBODY: ReadonlySet<string> = new Set(['room_agent', 'asker']);

/** Wake the holder of every case whose follow-up time has come and not yet woken it; the count woken. */
export async function wakeDueFollowUps(now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(cases)
      .set({ followUpWokenAt: now })
      .where(
        and(ne(cases.state, 'resolved'), lte(cases.followUpAt, now), isNull(cases.followUpWokenAt)),
      )
      .returning({
        id: cases.id,
        projectId: cases.projectId,
        waitingOnRole: cases.waitingOnRole,
        waitingOnProjectId: cases.waitingOnProjectId,
      });
    for (const c of claimed) {
      const seat = holderOf({
        projectId: c.projectId,
        waitingOn:
          c.waitingOnRole && c.waitingOnProjectId
            ? { role: c.waitingOnRole, projectId: c.waitingOnProjectId }
            : null,
      });
      const holder = WAKES_NOBODY.has(seat.role)
        ? { role: 'master' as const, projectId: c.projectId }
        : seat;
      await emitSeatWoken(tx, c.id, c.projectId, holder, 'follow_up');
    }
    return claimed.length;
  });
}
