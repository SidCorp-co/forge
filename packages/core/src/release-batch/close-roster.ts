// Closing a release's claimed issues, one write each under the finish's fence: the one closer a
// finish, a change-request settle and a shipped-in record share (`shipped-in.ts`), kept apart from
// `finish.ts` so a shipped-in record made at a finish imports no cycle.

import { sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import type { IssueStatus } from '../db/schema.js';
import { pipelineRuns } from '../db/schema.js';
import type { TransitionActor } from '../issues/index.js';
import { transitionIssueStatus } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { refuseLostReleaseClaim } from './claim-conflicts.js';
import { unclosedOf } from './close-failure.js';
import { withUnjudgedSaid } from './close-reason.js';
import { FENCE_LOST, type UnclosedIssue } from './refuse.js';

export interface ClaimedRow {
  id: string;
  status: IssueStatus;
  reopenCount: number;
  projectId: string;
}

export interface RosterCloseResult {
  closed: string[];
  failed: UnclosedIssue[];
}

/**
 * Run inside each closing write's own transaction, before it writes; throws to stop the close
 * where it stands. It holds the run row, so a takeover waits until that write has committed.
 */
export type RosterFence = ((tx: Tx) => Promise<void>) | undefined;

/**
 * Each claimed issue closed under the fence, its reason naming the criteria it closes unjudged
 * (`close-reason.ts:withUnjudgedSaid`); one that will not close is named with its reason. One
 * claimed already `closed` (met in scope, no shipped release holding it, `waitingForReleaseSql`) is
 * carried as it stands: the release moves no status, and its record is what reads it released.
 */
export async function closeRoster(
  claimed: ClaimedRow[],
  runId: string,
  actor: TransitionActor,
  fence: RosterFence,
  reason?: string,
): Promise<RosterCloseResult> {
  await recordRoster(runId, claimed);
  const closed: string[] = [];
  const failed: UnclosedIssue[] = [];

  for (const issue of claimed) {
    if (issue.status === 'closed') {
      closed.push(issue.id);
      continue;
    }
    try {
      const said = await withUnjudgedSaid(db, issue.id, runId, reason);
      await transitionIssueStatus(
        {
          id: issue.id,
          projectId: issue.projectId,
          status: issue.status,
          reopenCount: issue.reopenCount,
        },
        'closed',
        actor,
        {
          ...(said ? { reason: said } : {}),
          beforeStatusWrite: async (tx) => {
            await fence?.(tx);
            await refuseLostReleaseClaim(tx, issue.id, runId);
          },
        },
      );
      closed.push(issue.id);
    } catch (err) {
      if (isRefusal(err, FENCE_LOST)) throw err;
      if (isRefusal(err, 'NO_OP')) {
        closed.push(issue.id);
      } else {
        logger.warn({ err, issueId: issue.id, runId }, 'release-batch: failed to close issue');
        failed.push(unclosedOf(issue.id, err));
      }
    }
  }
  return { closed, failed };
}

/**
 * The release's roster, written on the run itself before any issue closes (ISS-1638, REQ-122 BC-11).
 * An issue's claim on the run is let go as the run completes, so the claim cannot say afterwards
 * which issues a shipped release carried; this record can, and the one roster judgement reads it
 * (`roster-judgement.ts:judgeRoster`). A later close into the same release adds to it.
 */
export async function recordRoster(
  runId: string,
  claimed: readonly { id: string }[],
): Promise<void> {
  if (claimed.length === 0) return;
  const ids = JSON.stringify(claimed.map((c) => c.id));
  await writeRunMetadata(runId, {
    touch: false,
    value: sql`jsonb_set(
      coalesce(${pipelineRuns.metadata}, '{}'::jsonb), '{roster}',
      (SELECT coalesce(jsonb_agg(DISTINCT v), '[]'::jsonb) FROM (
         SELECT jsonb_array_elements(coalesce(${pipelineRuns.metadata}->'roster', '[]'::jsonb)) AS v
         UNION SELECT jsonb_array_elements(${ids}::jsonb)
       ) u))`,
  });
}
