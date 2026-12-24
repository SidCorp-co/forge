/**
 * A declared run whose process died stays open: its declaration, issue lease and builder slot hold
 * until someone notices (ISS-2136). The heartbeat reaper (`run-session-reaper.ts`) catches a BOX that
 * went silent; this one catches a RUN that went silent on a box that is still answering. No model runs.
 *
 * What core can see of a declared run, and so what is read here: the session's heartbeat (the lease
 * write the box makes while the run is held), the transcript rows of the session (`agent_session_turns`),
 * the lease row's take (`issue_leases.acquiredAt`), and the master's answer (`zombieAnsweredAt`, written by
 * `answerSuspectedZombie`). The worktree's HEAD commit time and mtime are NOT reported to core: only the
 * box can read them, and `held-worktree` reports a head only for a worktree held after a run ended. That
 * gap is recorded on ISS-2136; the signals above are the ones read.
 *
 * Two steps, both the verdict's (`silent-run-verdict.ts`): mark a suspect and tell its master through
 * the existing wedge notice and master wake; end a suspect the master did not answer for 30 minutes,
 * through `closeRunSession` — the session goes terminal, which frees the slot and the lease, and the
 * issues it carried are handed back as a box close does. Core never touches the worktree.
 */

import {
  REVIEW_RUN_METADATA_KEY,
  RUN_ISSUES_METADATA_KEY,
  RUN_SESSION_KIND,
} from '@forge/contracts/agent-sessions';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessions, pipelineRuns } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { emitPipelineWedge, resolvePipelineWedge, writeRunMetadata } from '../pipeline/index.js';
import { masterFailurePorts } from './ports.js';
import { closeRunSession } from './run-session.js';
import { refreshBoxSlotsLater } from './run-slots-work.js';
import { SUSPECT_ANSWER_MS, silentRunVerdict } from './silent-run-verdict.js';

/** The mark on a run's metadata while it is a suspect. */
export const SUSPECTED_ZOMBIE_METADATA_KEY = 'suspectedZombie';
/** When a master last said the run is still working; a sign like any other, kept for good. */
export const ZOMBIE_ANSWERED_METADATA_KEY = 'zombieAnsweredAt';

interface SilentRunRow {
  sessionId: string;
  runId: string;
  deviceId: string;
  projectId: string;
  issueKeys: string[];
  lastSignAt: Date;
  lastSignKind: string;
  suspectedAt: Date | null;
}

export interface SilentRunReapResult {
  suspected: number;
  cleared: number;
  ended: number;
}

async function readOpenRuns(): Promise<SilentRunRow[]> {
  const rows = (await db.execute(sql`
    SELECT s.id AS session_id, s.pipeline_run_id AS run_id, s.device_id, s.project_id,
           COALESCE(r.metadata -> ${RUN_ISSUES_METADATA_KEY}, '[]'::jsonb) AS issue_keys,
           r.metadata -> ${SUSPECTED_ZOMBIE_METADATA_KEY} ->> 'at' AS suspected_at,
           signs.at AS last_sign_at, signs.kind AS last_sign_kind
      FROM agent_sessions s
      JOIN pipeline_runs r ON r.id = s.pipeline_run_id
      CROSS JOIN LATERAL (
        SELECT at, kind FROM (VALUES
          (s.last_heartbeat_at, 'lease write'),
          (s.started_at, 'start'),
          (s.created_at, 'declaration'),
          ((SELECT max(t.created_at) FROM agent_session_turns t WHERE t.agent_session_id = s.id), 'transcript'),
          ((SELECT max(l.acquired_at) FROM issue_leases l WHERE l.session_id = s.id), 'issue take'),
          ((r.metadata ->> ${ZOMBIE_ANSWERED_METADATA_KEY})::timestamptz, 'master answer')
        ) AS v(at, kind) WHERE at IS NOT NULL ORDER BY at DESC LIMIT 1
      ) signs
     WHERE s.kind = ${RUN_SESSION_KIND}
       AND s.status = 'running'
       AND s.device_id IS NOT NULL AND s.project_id IS NOT NULL
       AND r.metadata -> ${REVIEW_RUN_METADATA_KEY} IS NULL
  `)) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    sessionId: String(row.session_id),
    runId: String(row.run_id),
    deviceId: String(row.device_id),
    projectId: String(row.project_id),
    issueKeys: (row.issue_keys ?? []) as string[],
    lastSignAt: new Date(String(row.last_sign_at)),
    lastSignKind: String(row.last_sign_kind),
    suspectedAt: row.suspected_at ? new Date(String(row.suspected_at)) : null,
  }));
}

const minutesAgo = (now: Date, at: Date): number =>
  Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));

/** The notice, in the words a person reads on the bell: which run, what it last did, what to do. */
function noticeOf(run: SilentRunRow, now: Date) {
  const work = run.issueKeys.length > 0 ? run.issueKeys.join(', ') : 'a declared run';
  const quiet = minutesAgo(now, run.lastSignAt);
  const answerMin = SUSPECT_ANSWER_MS / 60_000;
  return {
    title: `A builder run on ${work} has gone quiet`,
    summary: `Its last sign of work was a ${run.lastSignKind}, ${quiet} minutes ago, and it has made no commit, written no transcript and renewed no lease since. Run ${run.runId} may be a zombie.`,
    nextStep: `Look at it; if it is working, say so (run-sessions still-working) or let it write. With no sign and no answer in ${answerMin} minutes its declaration is ended and its slot freed; its worktree is kept.`,
  };
}

async function markSuspect(run: SilentRunRow, now: Date): Promise<boolean> {
  const marked = await writeRunMetadata(run.runId, {
    merge: {
      [SUSPECTED_ZOMBIE_METADATA_KEY]: {
        at: now.toISOString(),
        lastSignAt: run.lastSignAt.toISOString(),
        lastSignKind: run.lastSignKind,
      },
    },
    when: sql`${pipelineRuns.metadata} -> ${SUSPECTED_ZOMBIE_METADATA_KEY} IS NULL`,
    touch: false,
  });
  if (!marked) return false;
  const notice = noticeOf(run, now);
  await emitPipelineWedge({
    projectId: run.projectId,
    hop: 'heartbeat',
    entity: 'run',
    entityId: run.runId,
    reason: notice.summary,
    action: notice.nextStep,
    ...notice,
  });
  // the master owes the answer, so it wakes only here, on a suspect
  await masterFailurePorts().wakeMasters(run.projectId);
  return true;
}

async function clearSuspect(run: SilentRunRow): Promise<void> {
  await writeRunMetadata(run.runId, {
    value: sql`${pipelineRuns.metadata} - ${SUSPECTED_ZOMBIE_METADATA_KEY}`,
    touch: false,
  });
  await resolvePipelineWedge(run.runId);
}

async function endSuspect(run: SilentRunRow): Promise<boolean> {
  const closed = await closeRunSession({
    deviceId: run.deviceId,
    sessionId: run.sessionId,
    outcome: 'died',
    detail: `suspected zombie: no commit, transcript or lease write since ${run.lastSignAt.toISOString()} and its master gave no answer in ${SUSPECT_ANSWER_MS / 60_000} minutes; its worktree is kept`,
  });
  if (!closed || closed.alreadyTerminal) return false;
  await resolvePipelineWedge(run.runId);
  refreshBoxSlotsLater(run.deviceId);
  return true;
}

/**
 * One pass over every open run declaration. Each run is judged on its own: one that throws is logged
 * and the rest still go, so a bad row never stops the reaper for the others.
 */
export async function reapSilentRuns(now: Date = new Date()): Promise<SilentRunReapResult> {
  const result: SilentRunReapResult = { suspected: 0, cleared: 0, ended: 0 };
  for (const run of await readOpenRuns()) {
    try {
      const verdict = silentRunVerdict({
        now,
        lastSignAt: run.lastSignAt,
        suspectedAt: run.suspectedAt,
      });
      if (verdict.act === 'suspect' && (await markSuspect(run, now))) result.suspected += 1;
      else if (verdict.act === 'clear') {
        await clearSuspect(run);
        result.cleared += 1;
      } else if (verdict.act === 'end' && (await endSuspect(run))) {
        result.ended += 1;
        logger.warn(
          { runSessionId: run.sessionId, runId: run.runId, issues: run.issueKeys },
          'silent-run-reaper: ended a suspected zombie run, worktree kept',
        );
      }
    } catch (err) {
      logger.error({ err, runId: run.runId }, 'silent-run-reaper: a run could not be judged');
    }
  }
  return result;
}

/**
 * The master's answer to a suspect: the run is still working. Written as a sign like any other, so
 * the clock restarts from now. False when the box's own run session is not open.
 */
export async function answerSuspectedZombie(args: {
  deviceId: string;
  sessionId: string;
}): Promise<boolean> {
  const [row] = await db
    .select({ runId: agentSessions.pipelineRunId })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.id, args.sessionId),
        eq(agentSessions.deviceId, args.deviceId),
        eq(agentSessions.kind, RUN_SESSION_KIND),
        eq(agentSessions.status, 'running'),
      ),
    );
  if (!row?.runId) return false;
  return writeRunMetadata(row.runId, {
    merge: { [ZOMBIE_ANSWERED_METADATA_KEY]: new Date().toISOString() },
    touch: false,
  });
}
