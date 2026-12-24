// Ends a declared run whose process died on a box that still answers: mark, wake its master, close (ISS-2136).
// Core reads only turn rows, lease writes and the master's answer, never the box heartbeat or a commit; the worktree is never touched here.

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
import { latestSign, SUSPECT_ANSWER_MS, silentRunVerdict } from './silent-run-verdict.js';

export const SUSPECTED_ZOMBIE_METADATA_KEY = 'suspectedZombie';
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
           s.started_at, s.created_at,
           (SELECT max(t.created_at) FROM agent_session_turns t WHERE t.agent_session_id = s.id) AS last_turn_at,
           (SELECT max(l.acquired_at) FROM issue_leases l WHERE l.session_id = s.id) AS last_lease_at,
           (r.metadata ->> ${ZOMBIE_ANSWERED_METADATA_KEY})::timestamptz AS answered_at
      FROM agent_sessions s
      JOIN pipeline_runs r ON r.id = s.pipeline_run_id
     WHERE s.kind = ${RUN_SESSION_KIND}
       AND s.status = 'running'
       AND s.device_id IS NOT NULL AND s.project_id IS NOT NULL
       AND r.metadata -> ${REVIEW_RUN_METADATA_KEY} IS NULL
  `)) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const at = (v: unknown): Date | null => (v ? new Date(String(v)) : null);
    // `last_heartbeat_at` is not read at all: a beat is no sign of work (silent-run-verdict.ts:Sign)
    const sign = latestSign([
      { at: at(row.created_at), kind: 'declaration' },
      { at: at(row.started_at), kind: 'start' },
      { at: at(row.last_turn_at), kind: 'turn row' },
      { at: at(row.last_lease_at), kind: 'lease write' },
      { at: at(row.answered_at), kind: 'master answer' },
    ]);
    if (!sign) throw new Error(`run session ${String(row.session_id)} has no declaration time`);
    return {
      sessionId: String(row.session_id),
      runId: String(row.run_id),
      deviceId: String(row.device_id),
      projectId: String(row.project_id),
      issueKeys: (row.issue_keys ?? []) as string[],
      lastSignAt: sign.at,
      lastSignKind: sign.kind,
      suspectedAt: row.suspected_at ? new Date(String(row.suspected_at)) : null,
    };
  });
}

const minutesAgo = (now: Date, at: Date): number =>
  Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));

function noticeOf(run: SilentRunRow, now: Date) {
  const work = run.issueKeys.length > 0 ? run.issueKeys.join(', ') : 'a declared run';
  const quiet = minutesAgo(now, run.lastSignAt);
  const answerMin = SUSPECT_ANSWER_MS / 60_000;
  return {
    title: `A builder run on ${work} has gone quiet`,
    summary: `Core read no turn, no lease write and no answer from run ${run.runId} in ${quiet} minutes (its last was a ${run.lastSignKind})). Core does not read commits, so check the worktree yourself: the run may be a zombie.`,
    nextStep: `Look at it. If it is working, answer from the box: POST /me/run-sessions/${run.sessionId}/still-working with the device credential (a forge-runner verb for it does not exist yet), or let the run write a turn. With no turn, lease write or answer in ${answerMin} minutes its declaration is ended and its slot freed; its worktree is kept.`,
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
    detail: `suspected zombie: no turn row, lease write or answer since ${run.lastSignAt.toISOString()} and its master gave no answer in ${SUSPECT_ANSWER_MS / 60_000} minutes; its worktree is kept`,
  });
  if (!closed || closed.alreadyTerminal) return false;
  await resolvePipelineWedge(run.runId);
  refreshBoxSlotsLater(run.deviceId);
  return true;
}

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
