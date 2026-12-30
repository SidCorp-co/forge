// FB-1502: a person's wait an aborted release named outlives its agent's shipped-in record. The record
// settles which release shipped the issue, never that wait; a hand cut or a move off the gate ends it.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  clearReleaseHolds,
  RELEASE_ABORT_BLOCKED,
  type ReleaseHold,
  writeReleaseHolds,
} from './hold.js';

const PERSON_WAIT_KEPT = ' Once that record is made, a person still owes this: ';

/** The agent's shipped-in hold, keeping the person's wait an aborted release named beside it. */
export function keepingPersonWait(owed: ReleaseHold, person: ReleaseHold | undefined): ReleaseHold {
  if (person === undefined) return owed;
  return { ...owed, reason: `${owed.reason}${PERSON_WAIT_KEPT}${person.waitingFor}.` };
}

/** Each row's standing abort hold, or the newest one its standing shipped-in hold keeps. */
export async function personWaitsOf(
  issueIds: readonly string[],
): Promise<Map<string, ReleaseHold>> {
  const out = new Map<string, ReleaseHold>();
  if (issueIds.length === 0) return out;
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (a.issue_id) a.issue_id AS "issueId", a.code, a.reason, a.owes,
           a.waiting_for AS "waitingFor"
      FROM release_holds s
      JOIN release_holds a ON a.issue_id = s.issue_id AND a.code = ${RELEASE_ABORT_BLOCKED}
     WHERE s.issue_id IN (${sql.join(
       issueIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       AND s.cleared_at IS NULL
       AND (s.code = ${RELEASE_ABORT_BLOCKED} OR strpos(s.reason, ${PERSON_WAIT_KEPT}) > 0)
     ORDER BY a.issue_id, a.held_at DESC
  `)) as unknown as Array<ReleaseHold & { issueId: string }>;
  for (const { issueId, ...hold } of rows) out.set(issueId, hold);
  return out;
}

/** After a no-release record: the person's wait stands alone, or no hold does; what comes next. */
export async function settleNoRelease(
  projectId: string,
  row: { id: string; issSeq: number; status: string },
): Promise<string> {
  const wait = (await personWaitsOf([row.id])).get(row.id);
  if (wait === undefined) await clearReleaseHolds([row.id]);
  else
    await writeReleaseHolds({
      projectId,
      issueIds: [row.id],
      holdFor: () => wait,
      now: new Date(),
    });
  const key = `ISS-${row.issSeq}`;
  if (row.status === 'closed') return `${key} is closed and now waits for no release.`;
  if (wait !== undefined) {
    return `${key} stays held for a person: ${wait.waitingFor}. No automatic or scheduled release cuts it until they act or it leaves the gate.`;
  }
  return `Nothing else holds ${key}: the next automatic release takes it.`;
}
