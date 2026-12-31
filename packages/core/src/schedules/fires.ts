// The one application writer of schedule_runs (design automation, steps tick, route, skipped,
// agent_runs and settle): every fire of every kind is opened here and a fire that ran no session is
// settled here once, each move through the kernel transition on the schedule-run machine. A fire
// that started a session settles when that session stops, whoever stops it, in the session move's
// own transaction (`agent-sessions/session-transition.ts:transitionSessions`); a session row deleted
// under a running fire is settled by trigger `forge_session_delete_settles_its_fire`. Nothing is
// copied onto the schedule; its last status is its newest fire (`lastFires`).

import { SCHEDULE_RUN_MACHINE } from '@forge/contracts/schedule-run-machine';
import type {
  ScheduleRunRecord,
  ScheduleRunSkipReason,
  ScheduleRunStatus,
  ScheduleRunTrigger,
} from '@forge/contracts/schedules';
import type { ScriptFiling, ScriptOpsCall, ScriptRead } from '@forge/contracts/script-sandbox';
import { and, desc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsPerProject } from '../db/read-memo.js';
import { agentSessions, scheduleRuns, schedules } from '../db/schema.js';
import { type KernelActor, type KernelExecutor, transition } from '../lifecycle/index.js';

/**
 * A script fire's record (REQ-37 BC-9, REQ-87 BC-4): who it read Forge as and every read with its
 * status; every ops call by name with its outcome, every filing, and the state it left where it
 * changed it.
 */
interface ScriptFireRecord {
  runAs?: string | null;
  reads?: ScriptRead[];
  opsCalls?: ScriptOpsCall[];
  filings?: ScriptFiling[];
  stateAfter?: Record<string, unknown> | null;
}

export type FireSettlement =
  | ({
      status: 'success';
      output?: string | null;
      pipelineRunId?: string | null;
    } & ScriptFireRecord)
  | ({
      status: 'skipped';
      reason: ScheduleRunSkipReason;
      refusal?: string | null;
      output?: string | null;
    } & ScriptFireRecord)
  | ({
      status: 'failed';
      error: string;
      output?: string | null;
      /** The code a fire core refused before it ran anything carries (`SCRIPT_OPS_NOT_READ_ONLY`). */
      refusal?: string | null;
    } & ScriptFireRecord);

interface FireSession {
  id: string;
  pipelineRunId: string;
}

export async function openFire(args: {
  scheduleId: string;
  projectId: string;
  trigger: ScheduleRunTrigger;
}): Promise<string> {
  const [fire] = await db
    .insert(scheduleRuns)
    .values({
      scheduleId: args.scheduleId,
      projectId: args.projectId,
      trigger: args.trigger,
      status: 'running',
      startedAt: new Date(),
    })
    .returning({ id: scheduleRuns.id });
  if (!fire) {
    throw new Error(`schedule_runs: opening a fire of schedule ${args.scheduleId} returned no row`);
  }
  return fire.id;
}

export async function attachFireSession(fireId: string, session: FireSession): Promise<void> {
  await db
    .update(scheduleRuns)
    .set({ sessionId: session.id, pipelineRunId: session.pipelineRunId })
    .where(eq(scheduleRuns.id, fireId));
}

// a fire settles once: the write matches only a fire still running and holding no
// session, so it never overrides the end the fire's own session records.
export async function settleFire(fireId: string, settlement: FireSettlement): Promise<boolean> {
  const set: Partial<typeof scheduleRuns.$inferInsert> = {
    finishedAt: new Date(),
    reason: settlement.status === 'skipped' ? settlement.reason : null,
    refusal: settlement.status === 'success' ? null : (settlement.refusal ?? null),
    error: settlement.status === 'failed' ? settlement.error : null,
  };
  if (settlement.output !== undefined) set.output = settlement.output;
  if (settlement.reads !== undefined) {
    set.runAs = settlement.runAs ?? null;
    set.reads = settlement.reads;
  }
  if (settlement.opsCalls !== undefined) set.opsCalls = settlement.opsCalls;
  if (settlement.filings !== undefined) set.filings = settlement.filings;
  if (settlement.stateAfter !== undefined) set.stateAfter = settlement.stateAfter;
  if (settlement.status === 'success' && settlement.pipelineRunId) {
    set.pipelineRunId = settlement.pipelineRunId;
  }
  const { rows } = await transition(db, SCHEDULE_RUN_MACHINE, {
    to: settlement.status,
    from: 'running',
    set,
    where: and(eq(scheduleRuns.id, fireId), sql`${scheduleRuns.sessionId} IS NULL`),
    reason: settlement.status === 'skipped' ? settlement.reason : null,
    actor: { type: 'system' },
    source: 'schedule-fire',
    returning: ['id'],
  });
  return rows.length > 0;
}

export async function recordGateRead(
  fireId: string,
  read: ScriptFireRecord & { output: string },
): Promise<void> {
  await db
    .update(scheduleRuns)
    .set({
      output: read.output,
      runAs: read.runAs ?? null,
      reads: read.reads ?? null,
      opsCalls: read.opsCalls ?? null,
      filings: read.filings ?? null,
      stateAfter: read.stateAfter ?? null,
    })
    .where(eq(scheduleRuns.id, fireId));
}

export type RecordRefusal = 'not-an-agent-run' | 'run-ended' | 'unknown-fire';

export async function recordRunRecord(
  fireId: string,
  record: ScheduleRunRecord,
): Promise<{ ok: true } | { ok: false; refusal: RecordRefusal }> {
  const [fire] = await db
    .select({ status: scheduleRuns.status, sessionId: scheduleRuns.sessionId })
    .from(scheduleRuns)
    .where(eq(scheduleRuns.id, fireId))
    .limit(1);
  if (!fire) return { ok: false, refusal: 'unknown-fire' };
  if (!fire.sessionId) return { ok: false, refusal: 'not-an-agent-run' };
  if (fire.status !== 'running') return { ok: false, refusal: 'run-ended' };
  const rows = await db
    .update(scheduleRuns)
    .set({ runRecord: record })
    .where(and(eq(scheduleRuns.id, fireId), eq(scheduleRuns.status, 'running')))
    .returning({ id: scheduleRuns.id });
  return rows.length > 0 ? { ok: true } : { ok: false, refusal: 'run-ended' };
}

export const scheduleRunGroup = (fireId: string): string => `item:schedule-run:${fireId}`;

export function scheduleRunIdOf(metadata: unknown): string | null {
  const meta = (metadata ?? {}) as Record<string, unknown>;
  return typeof meta.scheduleRunId === 'string' ? meta.scheduleRunId : null;
}

export async function handFireToRetry(args: {
  failedSessionId: string;
  retry: FireSession;
  disposition: string;
}): Promise<boolean> {
  const { rows } = await transition(db, SCHEDULE_RUN_MACHINE, {
    to: 'running',
    from: 'failed',
    set: {
      sessionId: args.retry.id,
      pipelineRunId: args.retry.pipelineRunId,
      finishedAt: null,
      judgedAt: null,
      recordFlaggedAt: null,
      error: null,
      refusal: null,
      disposition: args.disposition,
    },
    where: eq(scheduleRuns.sessionId, args.failedSessionId),
    reason: args.disposition,
    actor: { type: 'system' },
    source: 'schedule-fire-retry',
    returning: ['id'],
  });
  return rows.length > 0;
}

export async function recordFireDisposition(args: {
  failedSessionId: string;
  disposition: string;
}): Promise<boolean> {
  const rows = await db
    .update(scheduleRuns)
    .set({ disposition: args.disposition })
    .where(eq(scheduleRuns.sessionId, args.failedSessionId))
    .returning({ id: scheduleRuns.id });
  return rows.length > 0;
}

export interface LastFire {
  id: string;
  status: ScheduleRunStatus;
  trigger: ScheduleRunTrigger;
  startedAt: Date;
  finishedAt: Date | null;
  reason: ScheduleRunSkipReason | null;
  refusal: string | null;
  sessionId: string | null;
}

/** Each schedule's newest fire, by schedule id: what a schedule's last status, run and session are. */
export async function lastFires(
  projectId: string,
  scheduleIds?: readonly string[],
): Promise<Map<string, LastFire>> {
  if (scheduleIds?.length === 0) return new Map();
  // a project's alone are read for every project asked with it (ISS-1070 r6)
  const rows = scheduleIds
    ? await lastFiresWhere(
        and(
          eq(scheduleRuns.projectId, projectId),
          inArray(scheduleRuns.scheduleId, [...scheduleIds]),
        ),
      )
    : await rowsPerProject(
        'lastFires',
        projectId,
        (ids) => lastFiresWhere(inArray(scheduleRuns.projectId, [...ids])),
        (r) => r.projectId,
      );
  return new Map(rows.map(({ scheduleId, projectId: _p, ...f }) => [scheduleId, f]));
}

const lastFiresWhere = (where: SQL | undefined) =>
  db
    .selectDistinctOn([scheduleRuns.scheduleId], {
      scheduleId: scheduleRuns.scheduleId,
      projectId: scheduleRuns.projectId,
      id: scheduleRuns.id,
      status: scheduleRuns.status,
      trigger: scheduleRuns.trigger,
      startedAt: scheduleRuns.startedAt,
      finishedAt: scheduleRuns.finishedAt,
      reason: scheduleRuns.reason,
      refusal: scheduleRuns.refusal,
      sessionId: scheduleRuns.sessionId,
    })
    .from(scheduleRuns)
    .where(where)
    .orderBy(scheduleRuns.scheduleId, desc(scheduleRuns.createdAt), desc(scheduleRuns.id));

/**
 * The fires whose schedule kind owes a record, matched where that record is missing (ISS-814): a
 * `cleanup` fire's session owes a cleanup report naming the fire (REQ-79 BC-9). A session that ends
 * its turn without posting it — waiting on a notification nothing delivers — completes, and the fire
 * would read `success` with no report behind it (`VISION: state-never-lies`). Every other kind owes
 * nothing a completed session has to leave.
 */
const RECORD_MISSING = sql`EXISTS (
  SELECT 1 FROM schedules s
   WHERE s.id = ${scheduleRuns.scheduleId}
     AND s.kind = 'cleanup'
     AND NOT EXISTS (SELECT 1 FROM cleanup_reports c WHERE c.schedule_run_id = ${scheduleRuns.id}))`;

const ENDED_WITHOUT_REPORT = sql`'ended without a report: the cleanup session completed, and no cleanup report names fire ' || ${scheduleRuns.id}::text || '. The run posts one, red or green, with ' || chr(96) || 'fire' || chr(96) || ' set (POST /api/projects/:id/cleanup-reports) before its turn ends'`;

/** Where a silent session's box went offline since it was last heard, so the end names the box and not only the silence (ISS-2396 c5). */
const BOX_WENT_DOWN = sql`(SELECT '; its box ' || d.name || ' went offline at ' || to_char(off.at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI"Z"')
       || coalesce(' and came back at ' || to_char(back.at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI"Z"') || ', so it restarted or lost contact with Forge', ' and is still out of contact')
     FROM devices d
     JOIN LATERAL (SELECT k.created_at AS at FROM kernel_transitions k
                    WHERE k.entity = 'device' AND k.entity_id = d.id AND k.to_status = 'offline'
                      AND k.created_at >= coalesce(a.last_heartbeat_at, a.created_at)
                    ORDER BY k.created_at, k.id LIMIT 1) off ON true
     LEFT JOIN LATERAL (SELECT k.created_at AS at FROM kernel_transitions k
                         WHERE k.entity = 'device' AND k.entity_id = d.id AND k.to_status = 'online'
                           AND k.created_at > off.at
                         ORDER BY k.created_at, k.id LIMIT 1) back ON true
    WHERE d.id = a.device_id AND a.failure_reason IN ('heartbeat_timeout', 'runner_unreachable'))`;

/** The fires these sessions started, settled as their sessions ended: `success` for a completion,
 *  `failed` with the session's failure for anything else. A completion that leaves the record its
 *  fire's kind owes is `failed` too, naming the missing record (`RECORD_MISSING`). */
export async function settleSessionFires(
  exec: KernelExecutor,
  args: {
    sessionIds: readonly string[];
    sessionStatus: string;
    actor: KernelActor;
    source: string;
  },
): Promise<void> {
  if (args.sessionIds.length === 0) return;
  const ofSessions = inArray(scheduleRuns.sessionId, [...args.sessionIds]);
  const succeeded =
    args.sessionStatus === 'completed' || args.sessionStatus === 'completed_via_recovery';
  if (succeeded) {
    await transition(exec, SCHEDULE_RUN_MACHINE, {
      to: 'failed',
      from: 'running',
      where: and(ofSessions, RECORD_MISSING),
      set: { finishedAt: new Date(), error: ENDED_WITHOUT_REPORT, refusal: null } as never,
      returning: ['id'],
      reason: `its session ended ${args.sessionStatus} without the report its fire owes`,
      actor: args.actor,
      source: args.source,
    });
  }
  if (succeeded) {
    await transition(exec, SCHEDULE_RUN_MACHINE, {
      to: 'failed',
      from: 'running',
      where: and(ofSessions, sql`${scheduleRuns.runRecord} ->> 'couldNotAct' = 'true'`),
      set: {
        finishedAt: new Date(),
        error: sql`'ended failed: its own run record says it could not act: ' || left(coalesce(${scheduleRuns.runRecord} -> 'action' ->> 'said', ''), 300)`,
        refusal: null,
      } as never,
      returning: ['id'],
      reason: `its session ended ${args.sessionStatus}, and its record says it could not act`,
      actor: args.actor,
      source: args.source,
    });
  }
  await transition(exec, SCHEDULE_RUN_MACHINE, {
    to: succeeded ? 'success' : 'failed',
    from: 'running',
    where: ofSessions,
    set: {
      finishedAt: new Date(),
      error: succeeded
        ? null
        : sql`(SELECT coalesce(a.failure_reason, 'session ' || a.status) || coalesce(': ' || a.failure_detail, '') || coalesce(${BOX_WENT_DOWN}, '') FROM agent_sessions a WHERE a.id = ${scheduleRuns.sessionId})`,
      refusal: succeeded
        ? null
        : sql`(SELECT CASE WHEN a.failure_reason = 'session_authority_refused' AND split_part(a.failure_detail, ':', 1) ~ '^[A-Z][A-Z0-9_]*$' THEN split_part(a.failure_detail, ':', 1) END FROM agent_sessions a WHERE a.id = ${scheduleRuns.sessionId})`,
    } as never,
    returning: ['id'],
    reason: `its session ended ${args.sessionStatus}`,
    actor: args.actor,
    source: args.source,
  });
}

/** The project a fire belongs to, or null where no fire has this id. */
export async function fireProjectOf(fireId: string): Promise<string | null> {
  const [row] = await db
    .select({ projectId: scheduleRuns.projectId })
    .from(scheduleRuns)
    .where(eq(scheduleRuns.id, fireId))
    .limit(1);
  return row?.projectId ?? null;
}

export async function fireKindOf(
  fireId: string,
): Promise<{ projectId: string; kind: string } | null> {
  const [row] = await db
    .select({ projectId: scheduleRuns.projectId, kind: schedules.kind })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(eq(scheduleRuns.id, fireId))
    .limit(1);
  return row ?? null;
}

export async function fireSessionProjectOf(fireId: string): Promise<string | null> {
  const [row] = await db
    .select({ projectId: scheduleRuns.projectId, sessionProjectId: agentSessions.projectId })
    .from(scheduleRuns)
    .leftJoin(agentSessions, eq(agentSessions.id, scheduleRuns.sessionId))
    .where(eq(scheduleRuns.id, fireId))
    .limit(1);
  return row ? (row.sessionProjectId ?? row.projectId) : null;
}

/**
 * How long a script fire may stay `running` before nothing can still be running it: its script's
 * wall cap is 30 s and each ops call's 120 s, so ten minutes is past any live firing.
 */
export const SCRIPT_FIRE_ORPHAN_AFTER_MS = 10 * 60_000;

/**
 * Close every script fire still `running` long past any live firing (ISS-1130): the process that
 * ran it ended under it, a core restart, so nothing would ever settle it. It is failed naming that,
 * never left running. A fire that holds a session settles with its session and is not touched.
 */
export async function closeOrphanedScriptFires(now: Date): Promise<string[]> {
  const before = new Date(now.getTime() - SCRIPT_FIRE_ORPHAN_AFTER_MS);
  const error = `the fire was still running ${SCRIPT_FIRE_ORPHAN_AFTER_MS / 60_000} minutes after it started, past any live script firing: the core process running it ended under it (a restart), so it is closed here`;
  const { rows } = await transition(db, SCHEDULE_RUN_MACHINE, {
    to: 'failed',
    from: 'running',
    set: { finishedAt: now, error, refusal: null } as never,
    where: and(
      sql`${scheduleRuns.sessionId} IS NULL`,
      sql`${scheduleRuns.startedAt} < ${before.toISOString()}::timestamptz`,
      sql`EXISTS (SELECT 1 FROM ${schedules} s WHERE s.id = ${scheduleRuns.scheduleId} AND s.kind = 'script')`,
    ),
    reason: 'orphaned by a core restart',
    actor: { type: 'system' },
    source: 'schedule-fire-orphan',
    returning: ['id'],
  });
  return rows.map((r) => String((r as { id: string }).id));
}
