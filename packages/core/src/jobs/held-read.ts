// The jobs a project holds that wait for someone to put them back (ISS-1516): a `held` job whose hold
// does not release itself stands until a resume, so a room agent reads them to put one back
// (`resume-job.ts:resumeHeldJob`) rather than leaving the work standing.

import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobs } from '../db/schema.js';
import { holdReleasesItself, readHoldState } from './hold.js';

export interface HeldJobRead {
  id: string;
  type: string;
  issueId: string | null;
  /** When it was held; its queue time where no hold state names one. */
  since: string;
  reason: string | null;
  /** Whether the release sweep puts it back by itself: then a resume is not owed. */
  releasesItself: boolean;
}

/** The project's held jobs, oldest first. */
export async function listHeldJobs(projectId: string): Promise<HeldJobRead[]> {
  const rows = await db
    .select({
      id: jobs.id,
      type: jobs.type,
      issueId: jobs.issueId,
      queuedAt: jobs.queuedAt,
      payload: jobs.payload,
      failureReason: jobs.failureReason,
    })
    .from(jobs)
    .where(and(eq(jobs.projectId, projectId), eq(jobs.status, 'held')))
    .orderBy(asc(jobs.queuedAt))
    .limit(50);
  return rows.map((r) => {
    const hold = readHoldState(r.payload);
    return {
      id: r.id,
      type: r.type,
      issueId: r.issueId,
      since: hold?.heldAt ?? r.queuedAt.toISOString(),
      reason: hold?.reason ?? r.failureReason,
      releasesItself: holdReleasesItself(hold, r.failureReason),
    };
  });
}

/** One job's project, or null where no job has this id: the room's act refuses a job of another project by name. */
export async function projectOfJob(jobId: string): Promise<{
  projectId: string;
  status: string;
  type: string;
  cancellationRequested: boolean;
} | null> {
  const [row] = await db
    .select({
      projectId: jobs.projectId,
      status: jobs.status,
      type: jobs.type,
      cancellationRequested: jobs.cancellationRequested,
    })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  return row ?? null;
}
