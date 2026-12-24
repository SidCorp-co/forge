import { RUN_ISSUES_METADATA_KEY, RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { TERMINAL_AGENT_SESSION_STATUSES } from '@forge/contracts/session-machine';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import type { IssueStatus } from '../db/schema.js';
import { sqlTimestamp } from '../db/sql-timestamp.js';
import {
  applyStatusTransition,
  lastPassingCheckAt,
  listRecordEvents,
  RESCUE_CAP_REASON_LEAD,
} from '../issues/index.js';
import { traceStep } from '../lib/error-tracking.js';
import { logger } from '../lib/logger.js';
import { postCapReachedComment } from './autonomous-rescue-comment.js';
import { projectCreatorOf } from './ports.js';
import { emitPipelineWedge, rescueCapWedgeEntityId } from './wedge.js';

/**
 * Run sessions an issue may spend without moving on before it is parked for its master. Matches
 * `STAGE_STALL_CAP` deliberately — same question, same tolerance — but counts a different thing.
 */
const AUTONOMOUS_RESCUE_CAP = 3;

/**
 * Where an issue last moved on: a person decided (a park), it was delivered (awaiting release,
 * closed) or sent back (reopen). Run sessions before that are not charged to it.
 */
const MOVED_ON_STATUSES = [
  'needs_info',
  'on_hold',
  'awaiting_release',
  'closed',
  'reopen',
] as const;

const terminalSessionList = sql.join(
  TERMINAL_AGENT_SESSION_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);
const movedOnList = sql.join(
  MOVED_ON_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

/**
 * Run sessions over this issue that ended since it last moved on (issue-lifecycle `needs_info`): a
 * status move into `MOVED_ON_STATUSES`, or the issue's latest passing merge check, whichever is
 * later (ISS-1854: a slice lands under a passing check and the status stays). A failed check, or a
 * passing one on another issue, clears nothing. An issue with a landing mark (`merged_at`) spent
 * nothing: its work is delivered and waits on its record, so parking it at `on_hold` would hide a
 * landed issue behind a stop it never earned (ISS-649; ISS-2143 and ISS-2144 were parked this way
 * after their marks, by builder runs that ended on an `open` issue).
 */
async function countSpentRunSessions(projectId: string, issueId: string): Promise<number> {
  const checks = await listRecordEvents(issueId, { kinds: ['verification'], kernelOnly: true });
  const checkedAt = lastPassingCheckAt(checks);
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS n
      FROM issues i
      JOIN pipeline_runs r ON r.project_id = i.project_id
       AND r.metadata -> ${RUN_ISSUES_METADATA_KEY} ? ('ISS-' || i.iss_seq)
      JOIN agent_sessions s ON s.pipeline_run_id = r.id
     WHERE i.id = ${issueId}
       AND i.project_id = ${projectId}
       AND i.merged_at IS NULL
       AND s.kind = ${RUN_SESSION_KIND}
       AND s.status IN (${terminalSessionList})
       AND s.created_at > COALESCE((
             SELECT max(k.created_at) FROM kernel_transitions k
              WHERE k.entity = 'issue' AND k.entity_id = i.id
                AND k.to_status IN (${movedOnList})
           ), '-infinity'::timestamptz)
       AND s.created_at > ${sqlTimestamp(checkedAt ?? new Date(0))}
  `)) as unknown as Array<{ n: number }>;
  return rows[0]?.n ?? 0;
}

/** Where a capped issue is parked: an agent park, which waits on the master, never on a person. */
const RESCUE_CAP_PARK = 'on_hold' satisfies IssueStatus;

/**
 * Has this issue spent its run sessions? Parks it at `on_hold` as an agent park and comments when it
 * has, so the caller only has to skip. The park asks nobody a question and names no blocker, so
 * `issues/standing.ts:agentParkTurn` reads it as waiting on the master, who re-dispatches it with a
 * changed brief, drops it, or asks a person a question carrying a recommended answer (REQ-41 BC-11,
 * Issue lifecycle `on_hold`). A failed check or a refused park throws, so the caller skips the row
 * rather than rescuing past the cap; a refused park is also raised as a wedge.
 */
export async function checkAutonomousRescueCap(args: {
  projectId: string;
  issueId: string;
  status: IssueStatus;
  reopenCount: number;
}): Promise<{ capped: boolean }> {
  const spent = await countSpentRunSessions(args.projectId, args.issueId);
  if (spent < AUTONOMOUS_RESCUE_CAP) return { capped: false };

  try {
    await parkForMaster({ ...args, spent });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    await emitPipelineWedge({
      projectId: args.projectId,
      issueId: args.issueId,
      hop: 'result',
      entity: 'issue',
      entityId: rescueCapWedgeEntityId(args.issueId),
      reason: `rescue_cap_park_refused:${why}`,
      title: 'An issue spent its run sessions and could not be parked for its master',
      summary: `${spent} run sessions ended on this issue without it moving on, and moving it to \`${RESCUE_CAP_PARK}\` was refused: ${why}. It is no longer rescued; it waits here.`,
      nextStep: 'Read the refusal, settle what it names, then move the issue on by hand.',
      action: 'Settle the refused move; the issue is not being rescued.',
    });
    throw err;
  }
  return { capped: true };
}

async function parkForMaster(args: {
  projectId: string;
  issueId: string;
  status: IssueStatus;
  reopenCount: number;
  spent: number;
}): Promise<void> {
  const actorId = await projectCreatorOf(args.projectId);
  if (!actorId) throw new Error(`the project of issue ${args.issueId} has no owner to act as`);

  await applyStatusTransition(
    {
      id: args.issueId,
      projectId: args.projectId,
      status: args.status,
      reopenCount: args.reopenCount,
    },
    RESCUE_CAP_PARK,
    { id: actorId, ownerId: actorId },
    {
      reason: 'autonomous_rescue_cap_reached',
      transitionReason: `${args.spent} ${RESCUE_CAP_REASON_LEAD}; its master resumes it once with a changed brief, drops it, or asks a person. Parked by the reconciler's rescue cap (a sweep, not a person), from \`${args.status}\`; lift it by moving the issue back to \`${args.status}\`.`,
    },
  );

  await postCapReachedComment({
    issueId: args.issueId,
    authorId: actorId,
    fromStatus: args.status,
    cap: AUTONOMOUS_RESCUE_CAP,
    runSessions: args.spent,
  });

  logger.warn(
    { issueId: args.issueId, spent: args.spent, from: args.status, cap: AUTONOMOUS_RESCUE_CAP },
    'autonomous-rescue-cap: run sessions spent — parked the issue for its master',
  );
  traceStep({
    category: 'pipeline.autonomous.rescue_cap_reached',
    level: 'warning',
    data: { issueId: args.issueId, spent: args.spent, from: args.status },
  });
}
