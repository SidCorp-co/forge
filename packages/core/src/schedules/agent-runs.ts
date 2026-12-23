import {
  SCHEDULE_MAX_INTERVAL_FACTOR,
  SCHEDULE_NO_ACTION_LIMIT,
  type ScheduleRunRecord,
} from '@forge/contracts/schedules';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects, scheduleRuns, schedules } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { nextRunFor } from './cron.js';
import { scheduleRunGroup } from './fires.js';
import { schedulesPorts } from './ports.js';

const SWEEP_BATCH = 500;

// a failed fire may be handed to another box (`failover.ts`), which clears its failure; it is judged once that is settled
const FAILOVER_SETTLES_MS = 60_000;

const ENDED_AGENT_RUN = sql`(${scheduleRuns.status} IN ('success', 'failed') AND ${scheduleRuns.sessionId} IS NOT NULL AND ${scheduleRuns.refusal} IS NULL)`;

const tookAction = (record: ScheduleRunRecord | null): boolean => record?.action.taken === true;
const couldNotAct = (record: ScheduleRunRecord | null): boolean => record?.couldNotAct === true;
const breaksStreak = (r: { runRecord: ScheduleRunRecord | null }): boolean =>
  tookAction(r.runRecord) || couldNotAct(r.runRecord);

const COUNTED_RUNS = sql`(${scheduleRuns.status} = 'success' OR ${scheduleRuns.runRecord} ->> 'couldNotAct' = 'true')`;

export interface AgentRunSweep {
  flagged: number;
  stretched: number;
  ended: number;
  restored: number;
}

export async function sweepAgentRuns(now: Date = new Date()): Promise<AgentRunSweep> {
  const out: AgentRunSweep = { flagged: 0, stretched: 0, ended: 0, restored: 0 };
  const settled = await db
    .select({
      id: scheduleRuns.id,
      scheduleId: scheduleRuns.scheduleId,
      projectId: scheduleRuns.projectId,
      status: scheduleRuns.status,
      error: scheduleRuns.error,
      runRecord: scheduleRuns.runRecord,
      name: schedules.name,
      ownerId: schedules.ownerId,
    })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(
      and(
        isNull(scheduleRuns.judgedAt),
        ENDED_AGENT_RUN,
        or(
          eq(scheduleRuns.status, 'success'),
          lt(scheduleRuns.finishedAt, new Date(now.getTime() - FAILOVER_SETTLES_MS)),
        ),
      ),
    )
    .orderBy(asc(scheduleRuns.createdAt))
    .limit(SWEEP_BATCH);
  out.restored += await reviewStretches();
  if (settled.length === 0) return out;

  for (const run of settled) {
    if (run.runRecord) continue;
    if (await flagMissingRecord(run, now)) out.flagged += 1;
  }
  await db
    .update(scheduleRuns)
    .set({ judgedAt: now })
    .where(
      inArray(
        scheduleRuns.id,
        settled.map((r) => r.id),
      ),
    );

  const succeeded = settled.filter((r) => r.status === 'success');
  for (const scheduleId of new Set(succeeded.map((r) => r.scheduleId))) {
    const verdict = await judgeStreak(scheduleId, now);
    if (verdict) out[verdict] += 1;
  }
  return out;
}

async function flagMissingRecord(
  run: {
    id: string;
    projectId: string;
    status: string;
    error: string | null;
    name: string | null;
    ownerId: string | null;
  },
  now: Date,
): Promise<boolean> {
  const userId = run.ownerId ?? (await projectCreatorOf(run.projectId));
  if (!userId) {
    logger.warn({ fireId: run.id }, 'schedule.agent-runs: a run left no record and nobody owns it');
    return false;
  }
  const failed = run.status === 'failed';
  const name = run.name ?? 'a schedule';
  const ended = failed ? `failed (${(run.error ?? 'no cause recorded').slice(0, 300)})` : 'ended';
  await schedulesPorts().emitNotification({
    userId,
    projectId: run.projectId,
    type: 'schedule_report',
    severity: 'warning',
    title: `A scheduled run of "${name}" ${failed ? 'failed' : 'ended'} with no run record`,
    body: `Fire ${run.id} ${ended} without its delta, conclusion, action and next. Its prompt teaches the run to post them with POST /api/schedules/runs/${run.id}/record; read its session to see what it did, and tighten the schedule's prompt if it keeps ending without.`,
    scheduleRunId: run.id,
    groupKey: scheduleRunGroup(run.id),
  });
  await db.update(scheduleRuns).set({ recordFlaggedAt: now }).where(eq(scheduleRuns.id, run.id));
  return true;
}

async function projectCreatorOf(projectId: string): Promise<string | null> {
  const [row] = await db
    .select({ createdBy: projects.createdBy })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return row?.createdBy ?? null;
}

async function judgeStreak(
  scheduleId: string,
  now: Date,
): Promise<'stretched' | 'ended' | 'restored' | null> {
  const [schedule] = await db.select().from(schedules).where(eq(schedules.id, scheduleId)).limit(1);
  if (!schedule?.enabled) return null;
  const recent = await db
    .select({ id: scheduleRuns.id, runRecord: scheduleRuns.runRecord })
    .from(scheduleRuns)
    .where(
      and(
        eq(scheduleRuns.scheduleId, scheduleId),
        COUNTED_RUNS,
        or(isNotNull(scheduleRuns.runRecord), isNotNull(scheduleRuns.recordFlaggedAt)),
        schedule.adjustedAt ? gt(scheduleRuns.createdAt, schedule.adjustedAt) : undefined,
      ),
    )
    .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id))
    .limit(SCHEDULE_NO_ACTION_LIMIT);
  const newest = recent[0];
  if (!newest) return null;

  if (tookAction(newest.runRecord)) {
    if (schedule.intervalFactor === 1) return null;
    await db
      .update(schedules)
      .set({
        intervalFactor: 1,
        nextRunAt: nextRunFor(schedule.cron, now, schedule.timeZone),
        adjustedAt: now,
        adjustedNote: `back to its cron as written: run ${newest.id} took an action after the interval was stretched to every ${schedule.intervalFactor} slots`,
      })
      .where(eq(schedules.id, scheduleId));
    return 'restored';
  }
  if (recent.length < SCHEDULE_NO_ACTION_LIMIT || recent.some(breaksStreak)) {
    return null;
  }

  const runs = recent.map((r) => r.id).join(', ');
  if (schedule.intervalFactor >= SCHEDULE_MAX_INTERVAL_FACTOR) {
    const note = `ended: ${SCHEDULE_NO_ACTION_LIMIT} more runs in a row took no action at the longest stretch (every ${schedule.intervalFactor} slots of "${schedule.cron}"); runs ${runs}. Turn it on again (PUT /api/schedules/:id { enabled: true }) when something should wake it`;
    await db
      .update(schedules)
      .set({ enabled: false, nextRunAt: null, adjustedAt: now, adjustedNote: note })
      .where(eq(schedules.id, scheduleId));
    await tellOwnerOfEnd(schedule, note);
    return 'ended';
  }
  const factor = schedule.intervalFactor * 2;
  await db
    .update(schedules)
    .set({
      intervalFactor: factor,
      nextRunAt: nextRunFor(schedule.cron, now, schedule.timeZone, factor),
      adjustedAt: now,
      adjustedNote: `stretched to every ${factor} slots of "${schedule.cron}": its last ${SCHEDULE_NO_ACTION_LIMIT} runs took no action (runs ${runs})`,
    })
    .where(eq(schedules.id, scheduleId));
  return 'stretched';
}

// a stretch stands only while the runs it was taken on still read as no-action runs
async function reviewStretches(): Promise<number> {
  const stretched = await db
    .select()
    .from(schedules)
    .where(
      and(
        eq(schedules.enabled, true),
        gt(schedules.intervalFactor, 1),
        isNotNull(schedules.adjustedAt),
      ),
    );
  let restored = 0;
  for (const schedule of stretched) {
    if (!schedule.adjustedAt) continue;
    const evidence = await db
      .select({ id: scheduleRuns.id, runRecord: scheduleRuns.runRecord })
      .from(scheduleRuns)
      .where(
        and(
          eq(scheduleRuns.scheduleId, schedule.id),
          COUNTED_RUNS,
          or(isNotNull(scheduleRuns.runRecord), isNotNull(scheduleRuns.recordFlaggedAt)),
          lt(scheduleRuns.createdAt, schedule.adjustedAt),
        ),
      )
      .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id))
      .limit(SCHEDULE_NO_ACTION_LIMIT);
    const bad = evidence.find(breaksStreak);
    if (evidence.length >= SCHEDULE_NO_ACTION_LIMIT && !bad) continue;
    const now = new Date();
    await db
      .update(schedules)
      .set({
        intervalFactor: 1,
        nextRunAt: nextRunFor(schedule.cron, now, schedule.timeZone),
        adjustedAt: now,
        adjustedNote: `back to its cron as written: the stretch to every ${schedule.intervalFactor} slots no longer stands, ${bad ? `run ${bad.id} ${couldNotAct(bad.runRecord) ? 'could not act' : 'took an action'}` : `fewer than ${SCHEDULE_NO_ACTION_LIMIT} runs read as no-action`}`,
      })
      .where(eq(schedules.id, schedule.id));
    restored += 1;
  }
  return restored;
}

async function tellOwnerOfEnd(
  schedule: { id: string; name: string | null; projectId: string; ownerId: string | null },
  note: string,
): Promise<void> {
  const userId = schedule.ownerId ?? (await projectCreatorOf(schedule.projectId));
  if (!userId) return;
  await schedulesPorts().emitNotification({
    userId,
    projectId: schedule.projectId,
    type: 'schedule_report',
    severity: 'info',
    title: `The schedule "${schedule.name ?? schedule.id}" was ended: its runs took no action`,
    body: note,
  });
}

export interface AgentRunShare {
  runs: number;
  acted: number;
  noRecord: number;
  unchanged: number;
}

export async function agentRunShareOf(
  projectId: string,
  now: Date,
  windowMs = 24 * 3_600_000,
): Promise<AgentRunShare> {
  const since = new Date(now.getTime() - windowMs).toISOString();
  const rows = await db.execute<{
    runs: number;
    acted: number;
    no_record: number;
    unchanged: number;
  }>(sql`
    SELECT
      count(*) FILTER (WHERE ${ENDED_AGENT_RUN})::int AS runs,
      count(*) FILTER (WHERE ${ENDED_AGENT_RUN} AND run_record -> 'action' ->> 'taken' = 'true')::int AS acted,
      count(*) FILTER (WHERE ${ENDED_AGENT_RUN} AND run_record IS NULL)::int AS no_record,
      count(*) FILTER (WHERE status = 'skipped' AND reason = 'no-change')::int AS unchanged
    FROM ${scheduleRuns}
    WHERE project_id = ${projectId}::uuid AND finished_at >= ${since}::timestamptz
  `);
  const row = [...rows][0];
  return {
    runs: Number(row?.runs ?? 0),
    acted: Number(row?.acted ?? 0),
    noRecord: Number(row?.no_record ?? 0),
    unchanged: Number(row?.unchanged ?? 0),
  };
}

export function agentRunShareLine(share: AgentRunShare): string | null {
  if (share.runs === 0 && share.unchanged === 0) return null;
  const parts: string[] = [];
  if (share.runs > 0) {
    parts.push(
      `Scheduled agent runs, last 24h: ${share.acted} of ${share.runs} took an action (${Math.round((100 * share.acted) / share.runs)}%)`,
    );
    if (share.noRecord > 0) parts.push(`${share.noRecord} ended with no record`);
  }
  if (share.unchanged > 0) {
    parts.push(`${share.unchanged} scheduled reads found no change and woke no agent`);
  }
  return parts.join('; ');
}

export async function projectsWithAgentRuns(
  now: Date,
  windowMs = 24 * 3_600_000,
): Promise<string[]> {
  const since = new Date(now.getTime() - windowMs).toISOString();
  const rows = await db.execute<{ project_id: string }>(sql`
    SELECT DISTINCT project_id::text AS project_id
      FROM ${scheduleRuns}
     WHERE finished_at >= ${since}::timestamptz
       AND (${ENDED_AGENT_RUN} OR (status = 'skipped' AND reason = 'no-change'))
  `);
  return [...rows].map((r) => r.project_id);
}
