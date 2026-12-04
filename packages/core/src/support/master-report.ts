// A master's post in a room names a REAL report (ISS-1568, owner 2026-12-04). `report` was any string,
// so a master that added one posted its own words into a room (probe 201): the one thing a master
// still posts itself is a report, which answers nobody, so the name must be one a record backs. Two
// reports exist: a release check (`release <version>`, a release of this project) and the daily review
// (`daily review <YYYY-MM-DD>`, a day this project's daily-review schedule fired). Anything else is
// refused by name, and the words go to the room's bot with master-tells.

import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns, scheduleRuns, schedules } from '../db/schema.js';
import { no, type Outcome } from './outcome.js';

const RELEASE = /^release (\S{1,40})$/;
const DAILY = /^daily review (\d{4}-\d{2}-\d{2})$/;

/** What a valid `report` looks like, for the refusal that names it. */
export const REPORT_SHAPES =
  '"release <version>" of a release of this project, or "daily review <YYYY-MM-DD>" of a day its daily review fired';

/** Whether `report` names a release of the project, or a day its daily review ran: a record, never the string alone. */
export async function reportIsReal(projectId: string, report: string): Promise<boolean> {
  const release = RELEASE.exec(report);
  if (release) {
    const [row] = await db
      .select({ id: pipelineRuns.id })
      .from(pipelineRuns)
      .where(
        and(
          eq(pipelineRuns.projectId, projectId),
          eq(pipelineRuns.releaseVersion, release[1] as string),
        ),
      )
      .limit(1);
    return Boolean(row);
  }
  const daily = DAILY.exec(report);
  if (daily) {
    const [row] = await db
      .select({ id: scheduleRuns.id })
      .from(scheduleRuns)
      .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
      .where(
        and(
          eq(scheduleRuns.projectId, projectId),
          eq(schedules.kind, 'daily_review'),
          sql`(${scheduleRuns.startedAt} AT TIME ZONE 'UTC')::date = ${daily[1]}::date`,
        ),
      )
      .limit(1);
    return Boolean(row);
  }
  return false;
}

/** Null where the report is real; else the refusal, naming master-tells and the shapes a report takes. */
export async function reportRefusal(
  projectId: string,
  rid: string,
  report: string,
): Promise<Outcome<never> | null> {
  if (await reportIsReal(projectId, report)) return null;
  return no(
    'SUPPORT_MASTER_POST_NOT_A_REPORT',
    '/report',
    `"${report}" names no report of this project: a report is ${REPORT_SHAPES}. A master answers no one in ${rid} in its own words: hand the room's bot the facts with master-tells (\`thread\`, \`facts\`), and the bot tells the person, in one post, in its own voice. Nothing was posted.`,
  );
}
