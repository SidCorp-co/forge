// Ends a declared run whose process died on a box that still answers: mark, wake its master, close (ISS-2136).
// Core reads turn rows, lease writes, the master's answer and the work the box read on its disk (HEAD commit, checkout write, transcript write), never the bare heartbeat or a process alive; the worktree is never touched here.

import {
  REVIEW_RUN_METADATA_KEY,
  RUN_ISSUES_METADATA_KEY,
  RUN_SESSION_KIND,
} from '@forge/contracts/agent-sessions';
import { RUN_PROGRESS_METADATA_KEY } from '@forge/contracts/run-verdict';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessions, pipelineRuns } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { emitPipelineWedge, resolvePipelineWedge, writeRunMetadata } from '../pipeline/index.js';
import { masterFailurePorts } from './ports.js';
import { BOX_RUN_ID_METADATA_KEY, closeRunSession } from './run-session.js';
import { refreshBoxSlotsLater } from './run-slots-work.js';
import {
  noticeTarget,
  SUSPECT_ANSWER_MS,
  signOfRow,
  silentRunVerdict,
  WORK_SIGN_EVERY_MS,
  type WorkSignKind,
} from './silent-run-verdict.js';

export const SUSPECTED_ZOMBIE_METADATA_KEY = 'suspectedZombie';
export const ZOMBIE_ANSWERED_METADATA_KEY = 'zombieAnsweredAt';
export const WORK_SIGN_METADATA_KEY = 'workSign';

interface SilentRunRow {
  sessionId: string;
  runId: string;
  deviceId: string;
  projectId: string;
  issueKeys: string[];
  lastSignAt: Date;
  lastSignKind: string;
  suspectedAt: Date | null;
  declaringMasterUserId: string | null;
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
           (SELECT max((w.lease ->> 'renewedAt')::timestamptz)
              FROM issue_work_state w JOIN issues i ON i.id = w.issue_id
             WHERE i.project_id = s.project_id AND w.lease_device_id = s.device_id
               AND w.lease ->> 'renewedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
               AND ('ISS-' || i.iss_seq) IN (SELECT jsonb_array_elements_text(COALESCE(r.metadata -> ${RUN_ISSUES_METADATA_KEY}, '[]'::jsonb)))
               -- only the run's own holder: one that also holds a claim outside this run's issues is a master's or another run's pane, never this run's
               AND NOT EXISTS (
                 SELECT 1 FROM issue_work_state w2 JOIN issues i2 ON i2.id = w2.issue_id
                  WHERE w2.lease_holder = w.lease_holder AND i2.project_id = s.project_id
                    AND ('ISS-' || i2.iss_seq) NOT IN (SELECT jsonb_array_elements_text(COALESCE(r.metadata -> ${RUN_ISSUES_METADATA_KEY}, '[]'::jsonb))))
           ) AS last_renewal_at,
           (SELECT m.user_id FROM agent_sessions m WHERE m.id = s.parent_session_id AND m.kind = 'master') AS master_user_id,
           (r.metadata ->> ${ZOMBIE_ANSWERED_METADATA_KEY})::timestamptz AS answered_at,
           (r.metadata -> ${WORK_SIGN_METADATA_KEY} ->> 'at')::timestamptz AS work_at,
           r.metadata -> ${WORK_SIGN_METADATA_KEY} ->> 'kind' AS work_kind
      FROM agent_sessions s
      JOIN pipeline_runs r ON r.id = s.pipeline_run_id
     WHERE s.kind = ${RUN_SESSION_KIND}
       AND s.status = 'running'
       AND s.device_id IS NOT NULL AND s.project_id IS NOT NULL
       AND r.metadata -> ${REVIEW_RUN_METADATA_KEY} IS NULL
  `)) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const sign = signOfRow(row);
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
      declaringMasterUserId: row.master_user_id ? String(row.master_user_id) : null,
    };
  });
}

const minutesAgo = (now: Date, at: Date): number =>
  Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));

function noticeOf(run: SilentRunRow, now: Date, fellBack: boolean) {
  const work = run.issueKeys.length > 0 ? run.issueKeys.join(', ') : 'a declared run';
  const quiet = minutesAgo(now, run.lastSignAt);
  const answerMin = SUSPECT_ANSWER_MS / 60_000;
  return {
    title: `A builder run on ${work} has gone quiet`,
    summary: `Run ${run.runId} has shown no sign of work for ${quiet} minutes: no turn, lease write or renewal, answer, commit, checkout write or transcript write. Its last was a ${run.lastSignKind} at ${run.lastSignAt.toISOString()}. It may be a zombie.${fellBack ? ' No declaring master is recorded for this run, so the project creator is told.' : ''}`,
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
  const target = noticeTarget({
    declaringMasterUserId: run.declaringMasterUserId,
    creatorUserId: null, // emitPipelineWedge falls back to the project creator on a null target
  });
  const notice = noticeOf(run, now, target.fellBack);
  await emitPipelineWedge({
    projectId: run.projectId,
    hop: 'heartbeat',
    entity: 'run',
    entityId: run.runId,
    reason: notice.summary,
    action: notice.nextStep,
    notifyUserId: target.userId,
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
    detail: `suspected zombie: no turn row, lease write, answer, commit, checkout write or transcript write since ${run.lastSignAt.toISOString()} and its master gave no answer in ${SUSPECT_ANSWER_MS / 60_000} minutes; its worktree is kept`,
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

const sameKeys = (a: readonly string[], b: readonly string[]): boolean => {
  const norm = (keys: readonly string[]) => [...new Set(keys.map((k) => k.toUpperCase()))].sort();
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
};

export interface RunProgress {
  unpushedCommits: number | null;
  changedFiles: number | null;
}

/** Record a run's newest disk work once it leads the held one by a minute, and its checkout counts when they change. */
export async function noteWorkSign(args: {
  deviceId: string;
  projectId: string;
  issueKeys: readonly string[];
  /** The box's own id for the run, which finds a run over no issue (ISS-2396 c6); an older box sends none. */
  boxRunId?: string;
  sign: { at: Date; kind: WorkSignKind } | null;
  progress?: RunProgress | null;
  now?: Date;
}): Promise<boolean> {
  if (args.issueKeys.length === 0 && args.boxRunId === undefined) return false;
  const rows = (await db.execute(sql`
    SELECT r.id AS run_id, COALESCE(r.metadata -> ${RUN_ISSUES_METADATA_KEY}, '[]'::jsonb) AS issue_keys,
           r.metadata ->> ${BOX_RUN_ID_METADATA_KEY} AS box_run_id
      FROM agent_sessions s
      JOIN pipeline_runs r ON r.id = s.pipeline_run_id
     WHERE s.kind = ${RUN_SESSION_KIND} AND s.status = 'running'
       AND s.device_id = ${args.deviceId} AND s.project_id = ${args.projectId}
       AND r.metadata -> ${REVIEW_RUN_METADATA_KEY} IS NULL
  `)) as unknown as Array<{ run_id: string; issue_keys: string[]; box_run_id: string | null }>;
  const byBoxId = rows.filter((r) => args.boxRunId !== undefined && r.box_run_id === args.boxRunId);
  const matching =
    byBoxId.length > 0
      ? byBoxId
      : rows.filter(
          (r) => args.issueKeys.length > 0 && sameKeys(r.issue_keys ?? [], args.issueKeys),
        );
  const [run] = matching;
  if (!run || matching.length > 1) return false;
  let wrote = false;
  if (args.progress) {
    const { unpushedCommits, changedFiles } = args.progress;
    const held = sql`${pipelineRuns.metadata} -> ${RUN_PROGRESS_METADATA_KEY}`;
    wrote = await writeRunMetadata(run.run_id, {
      merge: {
        [RUN_PROGRESS_METADATA_KEY]: {
          unpushedCommits,
          changedFiles,
          readAt: (args.now ?? new Date()).toISOString(),
        },
      },
      when: sql`(${held} -> 'unpushedCommits') IS DISTINCT FROM ${JSON.stringify(unpushedCommits)}::jsonb
             OR (${held} -> 'changedFiles') IS DISTINCT FROM ${JSON.stringify(changedFiles)}::jsonb`,
      touch: false,
    });
  }
  if (!args.sign) return wrote;
  const behind = new Date(args.sign.at.getTime() - WORK_SIGN_EVERY_MS).toISOString();
  const signed = await writeRunMetadata(run.run_id, {
    merge: {
      [WORK_SIGN_METADATA_KEY]: { at: args.sign.at.toISOString(), kind: args.sign.kind },
    },
    when: sql`COALESCE((${pipelineRuns.metadata} -> ${WORK_SIGN_METADATA_KEY} ->> 'at')::timestamptz, 'epoch') < ${behind}::timestamptz`,
    touch: false,
  });
  return signed || wrote;
}
