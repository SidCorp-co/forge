// A stopped job's asked retry (ISS-2420): a new job linked by `retry_of`, never the stopped session, so
// it starts on the login active on the box that takes it; a steward job's is its module's.

import { LIVE_JOB_STATUSES } from '@forge/contracts/job-machine';
import {
  AUTO_RETRY_PAYLOAD_KEY,
  HOLD_PAYLOAD_KEY,
  UNMINTABLE_JOB_TYPES,
} from '@forge/contracts/jobs';
import { LIVE_PIPELINE_RUN_STATUSES } from '@forge/contracts/run-machine';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { db, type TxOnly } from '../db/client.js';
import { jobs, pipelineRuns } from '../db/schema.js';
import { notFound } from '../middleware/route-errors.js';
import { insertAndEnqueueJob, openIssueRun, openOneShotRun } from '../pipeline/index.js';
import { appendJobEvent } from './intervention-event.js';
import { poolPrompt } from './pool-served.js';
import { jobsPorts } from './ports.js';
import { refuseJob } from './refusals.js';

type JobRow = typeof jobs.$inferSelect;

const RETRIED_HERE: ReadonlySet<string> = new Set(['custom', 'onboarding', 'steward']);

const CHAIN_KEYS = [AUTO_RETRY_PAYLOAD_KEY, HOLD_PAYLOAD_KEY, 'paneLosses'];

export interface RetryAsk {
  actorUserId: string;
  reason: string;
  source: 'rest' | 'mcp';
}

export interface RetryAnswer {
  jobId: string;
  retries: string;
  status: string;
}

export function recordRetry(stopped: JobRow, ask: RetryAsk) {
  const said = { actor: ask.actorUserId, reason: ask.reason, source: ask.source };
  return async (tx: TxOnly, newJobId: string): Promise<void> => {
    await appendJobEvent(tx, stopped.id, 'intervention', {
      action: 'retry',
      ...said,
      previousStatus: stopped.status,
      issueId: stopped.issueId,
      retriedBy: newJobId,
    });
    await appendJobEvent(tx, newJobId, 'intervention', {
      action: 'retry',
      ...said,
      previousStatus: 'none',
      issueId: stopped.issueId,
      retries: stopped.id,
    });
  };
}

function refuseUnretried(job: JobRow): void {
  if (job.status === 'done') {
    throw refuseJob(
      'JOB_RETRY_FINISHED',
      `job ${job.id} finished \`done\`: its work is over and its records stand, so nothing is retried. Nothing was written.`,
    );
  }
  if (LIVE_JOB_STATUSES.includes(job.status)) {
    const how =
      job.status === 'held'
        ? `resume it (POST /api/jobs/${job.id}/resume) or cancel it`
        : `cancel it first (POST /api/jobs/${job.id}/cancel with the reason)`;
    throw refuseJob(
      'JOB_RETRY_STILL_LIVE',
      `job ${job.id} is ${job.status}, not stopped: a retry starts only once it has stopped, so no two panes act on one piece of work. To run it again, ${how}, then retry it. Nothing was written.`,
    );
  }
  if (!RETRIED_HERE.has(job.type)) {
    const why = (UNMINTABLE_JOB_TYPES as Record<string, string | undefined>)[job.type];
    throw refuseJob(
      'JOB_RETRY_NOT_RETRIED_HERE',
      `a \`${job.type}\` job is not retried here${why ? `: ${why}` : ''}. This door retries ${[...RETRIED_HERE].map((t) => `\`${t}\``).join(', ')} jobs. Nothing was written.`,
      '/type',
    );
  }
}

async function refuseLiveTwin(job: JobRow): Promise<void> {
  const [retry] = await db
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(and(eq(jobs.retryOf, job.id), inArray(jobs.status, [...LIVE_JOB_STATUSES])))
    .limit(1);
  if (retry) {
    throw refuseJob(
      'JOB_RETRY_EXISTS',
      `job ${job.id} already has a live retry, job ${retry.id} (${retry.status}): read that one, or cancel it before asking another. Nothing was written.`,
    );
  }
  if (!job.issueId) return;
  const [busy] = await db
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(
      and(
        eq(jobs.issueId, job.issueId),
        eq(jobs.type, job.type),
        ne(jobs.id, job.id),
        inArray(jobs.status, [...LIVE_JOB_STATUSES]),
      ),
    )
    .limit(1);
  if (busy) {
    throw refuseJob(
      'JOB_RETRY_SUBJECT_BUSY',
      `the issue job ${job.id} served already has a live \`${job.type}\` job, ${busy.id} (${busy.status}), and an issue holds one live job of a type. Nothing was written.`,
    );
  }
}

async function runFor(job: JobRow): Promise<string> {
  const [run] = await db
    .select({ status: pipelineRuns.status })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, job.pipelineRunId))
    .limit(1);
  if (run && (LIVE_PIPELINE_RUN_STATUSES as readonly string[]).includes(run.status)) {
    return job.pipelineRunId;
  }
  if (job.issueId)
    return (await openIssueRun({ projectId: job.projectId, issueId: job.issueId })).id;
  const opened = await openOneShotRun({
    projectId: job.projectId,
    kind: 'system',
    metadata: { source: 'jobs.retry', type: job.type, retries: job.id },
  });
  return opened.id;
}

async function requeueSame(job: JobRow, ask: RetryAsk): Promise<string> {
  const payload = { ...((job.payload ?? {}) as Record<string, unknown>) };
  for (const key of CHAIN_KEYS) delete payload[key];
  const { jobId } = await insertAndEnqueueJob({
    projectId: job.projectId,
    issueId: job.issueId,
    pipelineRunId: await runFor(job),
    createdBy: job.createdBy,
    type: job.type,
    skillName: typeof payload.skillName === 'string' ? payload.skillName : job.type,
    promptString: poolPrompt(payload) ?? '',
    payloadExtras: payload,
    modelTier: job.modelTier,
    retry: { of: job.id, alongside: recordRetry(job, ask) },
  });
  return jobId;
}

export async function retryStoppedJob(jobId: string, ask: RetryAsk): Promise<RetryAnswer> {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (!job) throw notFound('job not found');
  refuseUnretried(job);
  await refuseLiveTwin(job);
  let newJobId: string;
  if (job.type === 'steward') {
    const out = await jobsPorts().retryStewardJob(job, recordRetry(job, ask));
    if (!out.ok) throw refuseJob(out.code, out.detail);
    newJobId = out.jobId;
  } else {
    newJobId = await requeueSame(job, ask);
  }
  return { jobId: newJobId, retries: job.id, status: 'queued' };
}
