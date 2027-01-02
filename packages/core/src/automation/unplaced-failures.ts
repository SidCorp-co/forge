import type { UnplacedFailure } from '@forge/contracts/automation-standing';
import type { RunFailureKind } from '@forge/contracts/schedules';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { scheduleRuns, schedules } from '../db/schema.js';

const UNPLACED_MAX = 20;

/**
 * The refused deploys and repository reads a project's runs recorded with neither an integration
 * verification nor a case to the access holder (ISS-2284 c7): one with either is placed and left out.
 */
export async function unplacedFailuresOf(projectId: string): Promise<UnplacedFailure[]> {
  const failure = sql`${scheduleRuns.runRecord} -> 'failure'`;
  const rows = await db
    .select({
      fireId: scheduleRuns.id,
      scheduleId: scheduleRuns.scheduleId,
      scheduleName: schedules.name,
      kind: sql<RunFailureKind>`${failure} ->> 'kind'`,
      conclusion: sql<string>`${scheduleRuns.runRecord} ->> 'conclusion'`,
      at: sql<Date>`coalesce(${scheduleRuns.finishedAt}, ${scheduleRuns.startedAt})`,
    })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(
      and(
        eq(scheduleRuns.projectId, projectId),
        sql`jsonb_typeof(${failure}) = 'object'`,
        sql`NOT (${failure} ? 'verification')`,
        sql`NOT (${failure} ? 'case')`,
      ),
    )
    .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id))
    .limit(UNPLACED_MAX);
  return rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
}
