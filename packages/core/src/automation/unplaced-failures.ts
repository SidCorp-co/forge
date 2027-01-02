import type { UnplacedFailure } from '@forge/contracts/automation-standing';
import type { RunFailureKind } from '@forge/contracts/schedules';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsPerProject } from '../db/read-memo.js';
import { scheduleRuns, schedules } from '../db/schema.js';

const UNPLACED_MAX = 20;

const UNPLACED = sql`jsonb_typeof(run_record -> 'failure') = 'object'
  AND NOT (run_record -> 'failure' ? 'verification') AND NOT (run_record -> 'failure' ? 'case')`;

/**
 * The refused deploys and repository reads a project's runs recorded with neither an integration
 * verification nor a case to the access holder (ISS-2284 c7): one with either is placed and left out.
 * Read for every project asked with it in one statement, the newest of each ranked inside it.
 */
export async function unplacedFailuresOf(projectId: string): Promise<UnplacedFailure[]> {
  const rows = await rowsPerProject(
    'unplacedFailures',
    projectId,
    (ids) => {
      const projects = sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const newest = sql`${scheduleRuns.id} IN (
        SELECT id FROM (
          SELECT id, row_number() OVER (
                   PARTITION BY project_id ORDER BY created_at DESC, id DESC) AS rank
            FROM schedule_runs WHERE project_id IN (${projects}) AND ${UNPLACED}
        ) ranked WHERE rank <= ${UNPLACED_MAX})`;
      const failure = sql`${scheduleRuns.runRecord} -> 'failure'`;
      return db
        .select({
          projectId: scheduleRuns.projectId,
          fireId: scheduleRuns.id,
          scheduleId: scheduleRuns.scheduleId,
          scheduleName: schedules.name,
          kind: sql<RunFailureKind>`${failure} ->> 'kind'`,
          conclusion: sql<string>`${scheduleRuns.runRecord} ->> 'conclusion'`,
          at: sql<Date>`coalesce(${scheduleRuns.finishedAt}, ${scheduleRuns.startedAt})`,
        })
        .from(scheduleRuns)
        .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
        .where(and(inArray(scheduleRuns.projectId, [...ids]), newest))
        .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id));
    },
    (r) => r.projectId,
  );
  return rows.map(({ projectId: _p, ...r }) => ({ ...r, at: new Date(r.at).toISOString() }));
}
