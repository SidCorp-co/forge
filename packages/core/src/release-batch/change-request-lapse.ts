// ISS-670 (reopened): the wait of a change-request release on its owner ends in the owner's own
// act, accept or decline, or when the release is superseded; it is never left open for good. The
// orphan sweep skips such a run (`change-request-roster.ts:releaseEndsRun`) because it holds no job
// and no session, and that skip left two ends nothing took: an approver's return that nobody
// answered, and a roster another cut or abort already took from the run. This sweep ends those two,
// through the abort door, with the reason on the record. An undecided request is the owner's wait
// and is never ended here (`release-park.ts:refuseAbortWhileParked`).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { projectCreatorOf } from '../projects/index.js';
import { abortReleaseBatch } from './finish.js';

/** How long a returned release may wait for its master to answer or ask again. */
export const RETURNED_RELEASE_LAPSE_MS = 48 * 3_600_000;

export type ApprovalState = 'approved' | 'returned' | 'pending' | null;

export interface LapseFacts {
  /** The latest approval request's state; null where none was asked. */
  decision: ApprovalState;
  decidedAt: Date | null;
  now: Date;
  /** How many of the release's roster issues still hold this run's claim. */
  rosterHolding: number;
  rosterSize: number;
}

/** Why a change-request release's wait is over, or null where it still stands. */
export function lapseOf(f: LapseFacts): { kind: 'declined' | 'superseded'; reason: string } | null {
  if (f.decision === 'pending') return null;
  if (f.rosterSize > 0 && f.rosterHolding === 0) {
    return {
      kind: 'superseded',
      reason:
        'superseded: no issue of this release holds its claim any more (another cut or an abort took the roster), so it has nothing left to merge',
    };
  }
  if (
    f.decision === 'returned' &&
    f.decidedAt &&
    f.now.getTime() - f.decidedAt.getTime() >= RETURNED_RELEASE_LAPSE_MS
  ) {
    return {
      kind: 'declined',
      reason: `declined: the approver returned this release at ${f.decidedAt.toISOString()} and it was neither answered nor asked again within ${RETURNED_RELEASE_LAPSE_MS / 3_600_000} hours`,
    };
  }
  return null;
}

interface Row extends Record<string, unknown> {
  id: string;
  project_id: string;
  decision: 'approved' | 'returned' | null;
  asked: boolean;
  decided_at: string | null;
  roster_size: number;
  roster_holding: number;
}

/** End every change-request release whose wait is over; one that fails to end is left for the next pass. */
export async function endLapsedChangeRequestReleases(
  now: Date = new Date(),
): Promise<{ ended: number }> {
  const rows = await db.execute<Row>(sql`
    SELECT r.id, r.project_id, la.decision, (la.id IS NOT NULL) AS asked,
           la.decided_at::text AS decided_at,
           jsonb_array_length(coalesce(r.metadata -> 'issueIds', '[]'::jsonb))::int AS roster_size,
           (SELECT count(*)::int FROM issues i WHERE i.release_batch_run_id = r.id) AS roster_holding
      FROM pipeline_runs r
      LEFT JOIN LATERAL (
        SELECT a.id, a.decision, a.decided_at FROM release_approvals a
         WHERE a.run_id = r.id
         ORDER BY a.requested_at DESC, a.id DESC LIMIT 1
      ) la ON TRUE
     WHERE r.kind = 'system'
       AND r.status = 'running'
       AND (r.metadata ->> 'source') = 'release-batch'
       AND coalesce(jsonb_typeof(r.metadata -> 'changeRequests'), '') = 'array'
       AND r.metadata -> 'abort' IS NULL
     LIMIT 200`);
  let ended = 0;
  for (const row of rows) {
    const decision: ApprovalState = !row.asked ? null : (row.decision ?? 'pending');
    const lapse = lapseOf({
      decision,
      decidedAt: row.decided_at ? new Date(row.decided_at) : null,
      now,
      rosterHolding: row.roster_holding,
      rosterSize: row.roster_size,
    });
    if (!lapse) continue;
    try {
      const actor = await projectCreatorOf(row.project_id);
      if (!actor) throw new Error(`project ${row.project_id} has no creator to end the release as`);
      await abortReleaseBatch(row.id, lapse.reason, actor, { agency: 'agent' });
      ended++;
      logger.info({ runId: row.id, kind: lapse.kind }, 'change-request-lapse: release ended');
    } catch (err) {
      logger.error({ err, runId: row.id }, 'change-request-lapse: ending a release failed (skipped)');
    }
  }
  return { ended };
}
