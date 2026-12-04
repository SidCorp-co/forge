// A dispatched job whose run reads stuck, put back on the queue at the room's word (ISS-1517): its
// box is asked to stop it, the job ends `failed` and the retry engine places the next attempt on
// the same run, as it does for any failed job, so the attempt budget, the failover and the hold
// that follows a spent budget all hold here too. A job of a release is never restarted this way:
// a deploy half made is not safe to run twice, and it is its own run's to abort.

import { JOB_MACHINE } from '@forge/contracts/job-machine';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobs } from '../db/schema.js';
import { transition } from '../lifecycle/index.js';
import { notFound } from '../middleware/route-errors.js';
import { settleTranscriptAndUsage } from './finalize-done.js';
import { finalizeFailedJob } from './finalize-failure.js';
import { requestJobKill } from './kill-gate.js';
import { refuseJob } from './refusals.js';
import type { RetryOutcome } from './retry.js';

/** The job types a stalled-run restart never touches: a release's own abort ends those. */
export const RESTART_NEVER_TYPES: readonly string[] = ['release_batch'];

/** End the dispatched job as failed, ask its box to stop it, and let the retry engine place the next. */
export async function restartStalledJob(
  jobId: string,
  opts: { actorUserId: string; reason: string },
): Promise<{ jobId: string; retry: RetryOutcome }> {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (!job) throw notFound('job not found');
  if (job.status !== 'dispatched') {
    throw refuseJob('INVALID_STATE', `job is ${job.status}, not dispatched`);
  }
  if (RESTART_NEVER_TYPES.includes(job.type)) {
    throw refuseJob('INVALID_STATE', `a ${job.type} job is not restarted this way`);
  }
  if (job.cancellationRequested) {
    throw refuseJob('INVALID_STATE', 'a cancel is already asked of this job');
  }
  const [updated] = (
    await transition(db, JOB_MACHINE, {
      to: 'failed',
      from: 'dispatched',
      set: { error: opts.reason, finishedAt: new Date() },
      where: and(eq(jobs.id, jobId), eq(jobs.status, 'dispatched')),
      reason: opts.reason,
      actor: { type: 'user', id: opts.actorUserId, agency: 'agent' },
      source: 'job-restart-stalled',
    })
  ).rows;
  if (!updated) throw refuseJob('INVALID_STATE', 'job state changed mid-request');
  await requestJobKill(job, opts.reason);
  settleTranscriptAndUsage(updated);
  const retry = await finalizeFailedJob(updated, { error: opts.reason });
  return { jobId: updated.id, retry };
}
