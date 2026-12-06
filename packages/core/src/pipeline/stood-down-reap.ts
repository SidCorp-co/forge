// The empty runs a replacement left on a stood-down project (ISS-1639, REQ-122 criterion 4). While an
// owner's stand-down stands the box places no pane and registers no master, yet a replacement asked
// of it before core refused one by name opened a system run no job, no issue and no beating session
// holds. `run close` ends a run only from the daemon-spawned pane that declared it, so none of them
// could be ended by hand: core ends them here, naming nothing but the fact that nothing holds them.

import { LIVE_PIPELINE_RUN_STATUSES } from '@forge/contracts/run-machine';
import { LIVE_SESSION_STATUSES } from '@forge/contracts/session-machine';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterCommit, db } from '../db/client.js';
import { agentSessions, pipelineRuns } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { broadcastSessionEvent, SWEEP_SESSION_COLUMNS, transitionSessions } from './ports.js';
import { closeRunIfOneShotInTx } from './runs.js';

/** How long nothing may have held a run before it reads empty: a placement is not that slow. */
export const EMPTY_RUN_AFTER_MS = 5 * 60_000;

export interface StoodDownRunReapResult {
  reaped: number;
}

/**
 * Close every system run with no issue and no job, begun after the project was stood down, that no
 * session has beaten for `EMPTY_RUN_AFTER_MS`; the sessions still live on it are failed with it.
 */
export async function reapStoodDownEmptyRuns(
  now: Date = new Date(),
): Promise<StoodDownRunReapResult> {
  const quietBefore = new Date(now.getTime() - EMPTY_RUN_AFTER_MS).toISOString();
  const candidates = await db.execute<{ id: string }>(sql`
    SELECT r.id
      FROM pipeline_runs r
      JOIN master_stand_downs sd ON sd.project_id = r.project_id
     WHERE r.kind = 'system'
       AND r.issue_id IS NULL
       AND r.release_version IS NULL
       AND (r.metadata ->> 'source') IS DISTINCT FROM 'release-record'
       AND r.status IN ('running', 'paused')
       AND r.started_at >= sd.stood_down_at
       AND r.started_at < ${quietBefore}::timestamptz
       AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.pipeline_run_id = r.id)
       AND NOT EXISTS (
         SELECT 1 FROM agent_sessions s
          WHERE s.pipeline_run_id = r.id
            AND s.status IN ('queued', 'running', 'idle')
            AND COALESCE(s.last_heartbeat_at, s.started_at, s.updated_at, s.created_at) >= ${quietBefore}::timestamptz)
     ORDER BY r.started_at
     LIMIT 200`);
  let reaped = 0;
  for (const row of candidates) {
    try {
      const closed = await db.transaction(async (tx) => {
        const [open] = await tx
          .select({ id: pipelineRuns.id })
          .from(pipelineRuns)
          .where(
            and(
              eq(pipelineRuns.id, row.id),
              inArray(pipelineRuns.status, LIVE_PIPELINE_RUN_STATUSES),
            ),
          )
          .for('update');
        if (!open) return false;
        const flipped = (
          await transitionSessions(tx, {
            returning: SWEEP_SESSION_COLUMNS,
            to: 'failed',
            set: { failureReason: 'heartbeat_timeout', updatedAt: now },
            where: and(
              eq(agentSessions.pipelineRunId, row.id),
              inArray(agentSessions.status, LIVE_SESSION_STATUSES),
            ),
            reason: 'heartbeat_timeout',
            actor: { type: 'sweeper' },
            source: 'sweeper',
          })
        ).rows;
        afterCommit(() => {
          for (const s of flipped) {
            void broadcastSessionEvent(s.id, s.projectId, s.deviceId, 'agent-session.status', {
              status: 'failed',
              failureReason: 'heartbeat_timeout',
            }).catch((err: unknown) =>
              logger.warn({ err, sessionId: s.id }, 'stood-down-reap: the session push failed'),
            );
          }
        });
        return closeRunIfOneShotInTx(tx, row.id, 'cancelled');
      });
      if (closed) reaped += 1;
    } catch (err) {
      logger.error(
        { err, runId: row.id },
        'stood-down-reap: closing an empty run failed (skipped)',
      );
    }
  }
  if (reaped > 0)
    logger.info({ reaped }, 'stood-down-reap: empty runs of stood-down projects closed');
  return { reaped };
}
