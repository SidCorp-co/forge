import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import { transitionSessions } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { agentSessions, terminalAgentSessionStatuses } from '../db/schema.js';
import { releaseDeadHolds, releaseHoldsOf } from '../jobs/index.js';
import { logger } from '../lib/logger.js';
import { masterLastBeatSql, masterSilentSql } from './master-silence.js';
import { deviceKeepsSessionAlive, SESSION_SILENCE_TIMEOUT_S } from './session-silence.js';

const TERMINAL = sql.raw(terminalAgentSessionStatuses.map((s) => `'${s}'`).join(', '));

/**
 * Close the master sessions whose box has stopped answering, and say how many.
 * Flipping the row terminal invokes the descent in `agent-sessions/session-transition.ts:transitionSessions`,
 * which returns the children's issue leases.
 */
export async function reapSilentMasters(): Promise<number> {
  const silent = (await db.execute(sql`
    SELECT s.id, s.device_id, s.project_id,
           ${masterLastBeatSql('s')} AS last_beat_at,
           (SELECT d.last_seen_at FROM devices d WHERE d.id = s.device_id) AS device_seen_at,
           now() AS db_now
    FROM agent_sessions s
    WHERE s.kind = ${MASTER_SESSION_KIND}
      AND s.status NOT IN (${TERMINAL})
      AND ${masterSilentSql('s')}
  `)) as unknown as Array<Record<string, unknown>>;

  let closed = 0;
  for (const row of silent) {
    const sessionId = String(row.id);
    // its box's device still heartbeats: the beat is late, the box is not gone (ISS-2161)
    if (
      deviceKeepsSessionAlive({
        now: new Date(row.db_now as string | Date),
        lastBeatAt: new Date(row.last_beat_at as string | Date),
        deviceSeenAt: row.device_seen_at ? new Date(row.device_seen_at as string | Date) : null,
      })
    ) {
      continue;
    }
    const flipped = (
      await transitionSessions(db, {
        to: 'failed',
        set: {
          failureReason: 'runner_unreachable',
          failureDetail: 'master-reaper: heartbeat stopped',
          updatedAt: new Date(),
        },
        where: and(
          eq(agentSessions.id, sessionId),
          notInArray(agentSessions.status, [...terminalAgentSessionStatuses]),
        ),
        returning: ['id'],
        reason: 'master_session_box_silent',
        actor: { type: 'system' },
        source: 'master-reaper',
      })
    ).rows;
    if (flipped.length === 0) continue;
    closed += 1;
    await releaseHoldsForSession(sessionId);
    logger.warn(
      {
        masterSessionId: sessionId,
        deviceId: row.device_id ? String(row.device_id) : null,
        projectId: row.project_id ? String(row.project_id) : null,
      },
      'master-reaper: a master and everything it owned went silent, so it was closed',
    );
  }
  return closed;
}

/**
 * Release the holds nothing will start, and log each one with why, so the pool tells "nobody wanted
 * this" from "its holder died" from "its own session ended unstarted": a master terminal or silent,
 * or the held job's own session ended without starting (ISS-1258), whatever its master's state.
 *
 * The silence arm carries the SAME child-liveness guard as
 * {@link reapSilentMasters}: without it the box that function spares loses every
 * job it held one statement later. A TERMINAL master is not guarded.
 */
export async function reapDeadMasterHolds(): Promise<number> {
  const released = await releaseDeadHolds(masterSilentSql, SESSION_SILENCE_TIMEOUT_S);
  for (const row of released) {
    const base = {
      jobId: row.jobId,
      masterSessionId: row.formerHolder,
      masterStatus: row.masterStatus,
    };
    if (row.endedSession) {
      logger.warn(
        {
          ...base,
          sessionId: row.endedSession.id,
          sessionStatus: row.endedSession.status,
          failureReason: row.endedSession.failureReason,
        },
        `master-reaper: released a hold whose job's session ${row.endedSession.id} ended ${row.endedSession.status} (${row.endedSession.failureReason ?? 'no reason recorded'}) without starting`,
      );
      continue;
    }
    logger.warn(base, 'master-reaper: released a hold whose master is gone');
  }
  return released.length;
}

/**
 * Release the holds of one named session, for the daemon's socket-drop path.
 *
 * Distinct from {@link reapDeadMasterHolds} in trigger only — the daemon knows
 * immediately, where the sweep has to wait out a timeout it cannot shorten.
 */
export async function releaseHoldsForSession(sessionId: string): Promise<number> {
  const released = await releaseHoldsOf(sessionId);
  if (released > 0) {
    logger.info(
      { masterSessionId: sessionId, released },
      'master-reaper: master disconnected, holds returned to the pool',
    );
  }
  return released;
}
