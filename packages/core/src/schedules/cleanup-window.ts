// A project's cleanup window (REQ-79 BC-7, BC-19): its `cleanup` schedule, an ordinary schedule a
// person re-times like any other. A window exists only where a project turned one on (ISS-1049):
// reading or recording debt, rating a change high and a release going past the gate never create or
// enable one, so a project whose window a person disabled, or that never wanted one, keeps none on.

import type {
  CleanupLateReport,
  CleanupLeftTree,
  CleanupLeftWork,
  CleanupWindowRun,
} from '@forge/contracts/cleanup';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { scheduleRuns, schedules } from '../db/schema.js';

export interface CleanupWindow {
  scheduleId: string;
  cron: string;
  timeZone: string | null;
  enabled: boolean;
  nextRunAt: string | null;
  /** Its newest fire, as the schedule's last status reads it (ISS-1058); null where it never fired. */
  lastRun: CleanupWindowRun | null;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

/**
 * The window's newest fire, read from the fire's own record: running since when, or how it ended and
 * whether a cleanup report names it. A run that ended without one says so (`fires.ts:settleSessionFires`
 * records why), so the row never shows an older report as if it were this run's.
 */
async function lastRunOf(
  scheduleId: string,
  executor: Pick<Tx, 'select'>,
): Promise<CleanupWindowRun | null> {
  const [fire] = await executor
    .select({
      id: scheduleRuns.id,
      status: scheduleRuns.status,
      startedAt: scheduleRuns.startedAt,
      finishedAt: scheduleRuns.finishedAt,
      error: scheduleRuns.error,
      leftWork: scheduleRuns.leftWork,
      // the column named whole: a bare "id" here would read the report's own id
      reported: sql<boolean>`EXISTS (SELECT 1 FROM cleanup_reports c WHERE c.schedule_run_id = schedule_runs.id)`,
      lateReport: sql<CleanupLateReport | null>`(SELECT jsonb_build_object('reportId', c.id, 'at', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'branch', c.branch, 'commit', c.head_sha)
          FROM cleanup_reports c
         WHERE c.schedule_run_id = schedule_runs.id AND c.superseded_by IS NULL
           AND c.created_at > schedule_runs.finished_at
         ORDER BY c.created_at DESC LIMIT 1)`,
    })
    .from(scheduleRuns)
    .where(eq(scheduleRuns.scheduleId, scheduleId))
    .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id))
    .limit(1);
  if (!fire) return null;
  return {
    id: fire.id,
    status: fire.status,
    startedAt: fire.startedAt.toISOString(),
    finishedAt: iso(fire.finishedAt),
    reported: Boolean(fire.reported),
    error: fire.error ?? null,
    lateReport: fire.lateReport ?? null,
    leftWork: fire.leftWork ?? null,
  };
}

const windowOf = (
  row: typeof schedules.$inferSelect,
  lastRun: CleanupWindowRun | null,
): CleanupWindow => ({
  scheduleId: row.id,
  cron: row.cron,
  timeZone: row.timeZone,
  enabled: row.enabled,
  nextRunAt: iso(row.nextRunAt),
  lastRun,
});

/** The project's first cleanup schedule with its newest fire, or null where it has none. */
export async function readCleanupWindow(
  projectId: string,
  executor: Pick<Tx, 'select'> = db,
): Promise<CleanupWindow | null> {
  const [row] = await executor
    .select()
    .from(schedules)
    .where(and(eq(schedules.projectId, projectId), eq(schedules.kind, 'cleanup')))
    .orderBy(asc(schedules.createdAt))
    .limit(1);
  return row ? windowOf(row, await lastRunOf(row.id, executor)) : null;
}

export interface UnreportedCleanupRun {
  id: string;
  finishedAt: string;
  error: string | null;
  leftWork: CleanupLeftWork | null;
}

/**
 * The newest cleanup run that ended failed with no report, where no later run of the project has
 * reported since (ISS-2284 c70): what the master's pass says until a report covers it.
 */
export const unreportedRunUncovered = (projectId: string) =>
  unreportedRunBefore(projectId, '', true);

export async function unreportedRunBefore(
  projectId: string,
  fireId: string,
  uncovered = false,
): Promise<UnreportedCleanupRun | null> {
  const [row] = await db
    .select({
      id: scheduleRuns.id,
      finishedAt: scheduleRuns.finishedAt,
      error: scheduleRuns.error,
      leftWork: scheduleRuns.leftWork,
    })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(
      and(
        eq(schedules.projectId, projectId),
        eq(schedules.kind, 'cleanup'),
        sql`${scheduleRuns.id}::text <> ${fireId}`,
        sql`${scheduleRuns.finishedAt} IS NOT NULL`,
        sql`NOT EXISTS (SELECT 1 FROM cleanup_reports c WHERE c.schedule_run_id = ${scheduleRuns.id})`,
        sql`${scheduleRuns.status} = 'failed'`,
        uncovered
          ? sql`NOT EXISTS (SELECT 1 FROM schedule_runs l JOIN cleanup_reports c ON c.schedule_run_id = l.id
                 WHERE l.schedule_id = ${scheduleRuns.scheduleId} AND l.created_at > ${scheduleRuns.createdAt})`
          : undefined,
      ),
    )
    .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id))
    .limit(1);
  if (!row?.finishedAt) return null;
  return {
    id: row.id,
    finishedAt: row.finishedAt.toISOString(),
    error: row.error ?? null,
    leftWork: row.leftWork ?? null,
  };
}

export async function recordFireLeftWork(args: {
  deviceId: string;
  sessionId: string;
  trees: CleanupLeftTree[];
  unread: string | null;
}): Promise<{ fire: string } | null> {
  const [box] = [
    ...(await db.execute<{ name: string }>(
      sql`SELECT d.name FROM agent_sessions a JOIN devices d ON d.id = a.device_id
           WHERE a.id = ${args.sessionId}::uuid AND a.device_id = ${args.deviceId}::uuid`,
    )),
  ];
  if (!box) return null;
  const leftWork: CleanupLeftWork = {
    at: new Date().toISOString(),
    box: box.name,
    trees: args.trees,
    unread: args.unread,
  };
  const [fire] = await db
    .update(scheduleRuns)
    .set({ leftWork })
    .where(eq(scheduleRuns.sessionId, args.sessionId))
    .returning({ id: scheduleRuns.id });
  return fire ? { fire: fire.id } : null;
}
