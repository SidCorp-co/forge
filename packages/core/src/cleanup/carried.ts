// What a release cut naming a cleanup run carries (REQ-158, ISS-2334): the run, by the schedule fire
// that started it, and the head its current report left on the base. The release module asks; the
// report rows stay this module's.

import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { cleanupReports } from '../db/schema-cleanup.js';
import { fireKindOf } from '../schedules/index.js';

export type CleanupRunHead =
  | { kind: 'unknown' }
  | { kind: 'unreported' }
  | { kind: 'reported'; run: string; branch: string; head: string };

/** The head the cleanup run `fire` reported leaving, by its current report. */
export async function cleanupRunHead(projectId: string, fire: string): Promise<CleanupRunHead> {
  const owner = await fireKindOf(fire);
  if (!owner || owner.projectId !== projectId || owner.kind !== 'cleanup')
    return { kind: 'unknown' };
  const [report] = await db
    .select({ branch: cleanupReports.branch, head: cleanupReports.headSha })
    .from(cleanupReports)
    .where(
      and(
        eq(cleanupReports.projectId, projectId),
        eq(cleanupReports.scheduleRunId, fire),
        isNull(cleanupReports.supersededBy),
      ),
    )
    .orderBy(desc(cleanupReports.createdAt), desc(cleanupReports.id))
    .limit(1);
  if (!report) return { kind: 'unreported' };
  return { kind: 'reported', run: fire, branch: report.branch, head: report.head.toLowerCase() };
}
