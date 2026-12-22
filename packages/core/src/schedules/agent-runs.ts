// What core reads of a scheduled agent run once it has settled (ISS-2047, REQ-139), by the minute
// sweep and never by a model: a run that ended with no four-line record is flagged to its schedule's
// owner; three runs in a row that took no action stretch the schedule's interval or, at the longest
// stretch, end it, recording why on the schedule; a run that acts brings a stretched schedule back to
// its cron; and the share of the day's runs that acted is read for the owner's evening message. A
// run is counted once (`judged_at`), so the sweep is the same on every minute it runs.

import {
  SCHEDULE_MAX_INTERVAL_FACTOR,
  SCHEDULE_NO_ACTION_LIMIT,
  type ScheduleRunRecord,
} from '@forge/contracts/schedules';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects, scheduleRuns, schedules } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { nextRunFor } from './cron.js';
import { schedulesPorts } from './ports.js';

/** The most settled runs one sweep reads; the rest are read by the next minute's. */
const SWEEP_BATCH = 500;

const tookAction = (record: ScheduleRunRecord | null): boolean => record?.action.taken === true;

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
      runRecord: scheduleRuns.runRecord,
      name: schedules.name,
      ownerId: schedules.ownerId,
    })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(
      and(
        isNull(scheduleRuns.judgedAt),
        sql`${scheduleRuns.sessionId} IS NOT NULL`,
        inArray(scheduleRuns.status, ['success', 'failed']),
        eq(schedules.kind, 'prompt'),
      ),
    )
    .orderBy(asc(scheduleRuns.createdAt))
    .limit(SWEEP_BATCH);
  if (settled.length === 0) return out;

  const succeeded = settled.filter((r) => r.status === 'success');
  for (const run of succeeded) {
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

  for (const scheduleId of new Set(succeeded.map((r) => r.scheduleId))) {
    const verdict = await judgeStreak(scheduleId, now);
    if (verdict) out[verdict] += 1;
  }
  return out;
}

/** Tell the schedule's owner (else its project's creator) a settled run left no record; stamp it only once told. */
async function flagMissingRecord(
  run: { id: string; projectId: string; name: string | null; ownerId: string | null },
  now: Date,
): Promise<boolean> {
  const userId = run.ownerId ?? (await projectCreatorOf(run.projectId));
  if (!userId) {
    logger.warn({ fireId: run.id }, 'schedule.agent-runs: a run left no record and nobody owns it');
    return false;
  }
  await schedulesPorts().emitNotification({
    userId,
    projectId: run.projectId,
    type: 'schedule_report',
    severity: 'warning',
    title: `A scheduled run of "${run.name ?? 'a schedule'}" ended with no run record`,
    body: `Fire ${run.id} ended without its delta, conclusion, action and next. Its prompt teaches the run to post them with POST /api/schedules/runs/${run.id}/record; read its session to see what it did, and tighten the schedule's prompt if it keeps ending without.`,
    scheduleRunId: run.id,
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

/**
 * Read one schedule's newest agent runs since core last adjusted it: an action brings a stretched
 * schedule back to its cron; `SCHEDULE_NO_ACTION_LIMIT` runs in a row without one double its interval,
 * or end it where it is already at the longest stretch. Each is recorded on the schedule.
 */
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
        eq(scheduleRuns.status, 'success'),
        sql`${scheduleRuns.sessionId} IS NOT NULL`,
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
  if (recent.length < SCHEDULE_NO_ACTION_LIMIT || recent.some((r) => tookAction(r.runRecord))) {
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
  /** Scheduled agent runs that settled `success` in the window. */
  runs: number;
  /** Of those, the runs whose record says an action was taken. */
  acted: number;
  /** Of those, the runs that left no record at all. */
  noRecord: number;
  /** Fires whose gate script found no change and started no session. */
  unchanged: number;
}

/** The project's scheduled agent runs of the day before `now`, and how many of them acted. */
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
      count(*) FILTER (WHERE r.status = 'success' AND r.session_id IS NOT NULL AND s.kind = 'prompt')::int AS runs,
      count(*) FILTER (WHERE r.status = 'success' AND r.session_id IS NOT NULL AND s.kind = 'prompt'
                         AND r.run_record -> 'action' ->> 'taken' = 'true')::int AS acted,
      count(*) FILTER (WHERE r.status = 'success' AND r.session_id IS NOT NULL AND s.kind = 'prompt'
                         AND r.run_record IS NULL)::int AS no_record,
      count(*) FILTER (WHERE r.status = 'skipped' AND r.reason = 'no-change')::int AS unchanged
    FROM schedule_runs r
    JOIN schedules s ON s.id = r.schedule_id
    WHERE r.project_id = ${projectId}::uuid AND r.finished_at >= ${since}::timestamptz
  `);
  const row = [...rows][0];
  return {
    runs: Number(row?.runs ?? 0),
    acted: Number(row?.acted ?? 0),
    noRecord: Number(row?.no_record ?? 0),
    unchanged: Number(row?.unchanged ?? 0),
  };
}

/** The one line of the owner's evening message about scheduled agent runs; null where the day had none. */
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

/** The projects with a scheduled agent run or a read that woke none, in the day before `now`. */
export async function projectsWithAgentRuns(
  now: Date,
  windowMs = 24 * 3_600_000,
): Promise<string[]> {
  const since = new Date(now.getTime() - windowMs).toISOString();
  const rows = await db.execute<{ project_id: string }>(sql`
    SELECT DISTINCT r.project_id::text AS project_id
      FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
     WHERE r.finished_at >= ${since}::timestamptz
       AND ((r.status = 'success' AND r.session_id IS NOT NULL AND s.kind = 'prompt')
            OR (r.status = 'skipped' AND r.reason = 'no-change'))
  `);
  return [...rows].map((r) => r.project_id);
}
