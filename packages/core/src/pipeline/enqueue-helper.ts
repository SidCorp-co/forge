import { db, type TxOnly } from '../db/client.js';
import type { JobType, jobs } from '../db/schema.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { AUTONOMOUS_ENTRY_STATUS } from './autonomous-mode.js';
import { insertJobRow, wakeMastersForProject } from './ports.js';
import { refusePipeline } from './refuse.js';
import { setCurrentStep } from './runs.js';

type JobRow = typeof jobs.$inferSelect;

interface InsertAndEnqueueArgs {
  projectId: string;
  /** NULL for issue-less one-shot jobs (e.g. `smoke` canaries on a 'system'
   *  run, ISS-455). The active-job unique index is per (issueId, type), so
   *  null-issue callers must dedupe themselves. */
  issueId: string | null;
  pipelineRunId: string;
  createdBy: string;
  type: JobType;
  skillName: string;
  promptString: string;
  payloadExtras: Record<string, unknown>;
  /** Caller queries an existing active job in case of unique-violation so the error includes the racing jobId. */
  resolveRacingJobId?: () => Promise<string | null>;
  /** The earliest the pool offers it: a job placed to wait out its item's last failures (ISS-1415). */
  retryAfterAt?: Date;
  /** Placed held, for a person's resume, naming why: the pool offers it to no box until then. */
  heldFor?: string;
  modelTier?: JobRow['modelTier'];
  retry?: { of: string; alongside: (tx: TxOnly, jobId: string) => Promise<void> };
}

/**
 * Insert a queued `jobs` row the pool will offer (from `retryAfterAt`, or held for a person where
 * `heldFor` names why), link its `currentStep` on the run, and wake the project's masters. A
 * unique-violation on (issueId, type) is refused `ACTIVE_JOB_CONFLICT`.
 */
export async function insertAndEnqueueJob(args: InsertAndEnqueueArgs): Promise<{ jobId: string }> {
  let insertedId: string | null = null;
  try {
    const inserted = await db.transaction(async (tx) => {
      const row = await insertJobRow(tx, {
        projectId: args.projectId,
        issueId: args.issueId,
        pipelineRunId: args.pipelineRunId,
        createdBy: args.createdBy,
        type: args.type,
        payload: {
          skillName: args.skillName,
          promptString: args.promptString,
          ...args.payloadExtras,
        },
        status: args.heldFor ? 'held' : 'queued',
        ...(args.heldFor ? { failureReason: args.heldFor } : {}),
        ...(args.retryAfterAt ? { retryAfterAt: args.retryAfterAt } : {}),
        ...(args.modelTier ? { modelTier: args.modelTier } : {}),
        ...(args.retry ? { retryOf: args.retry.of } : {}),
      });
      if (args.retry) await args.retry.alongside(tx, row.id);
      return row;
    });
    insertedId = inserted.id;
  } catch (err) {
    if (isUniqueViolation(err)) {
      const racing = (await args.resolveRacingJobId?.()) ?? null;
      throw refusePipeline(
        'ACTIVE_JOB_CONFLICT',
        `an active ${args.type} job already exists for this issue${racing ? ` (job ${racing})` : ''}; it finishes or is cancelled before another is queued`,
      );
    }
    throw err;
  }
  if (!insertedId) throw new Error('jobs: insert returned no row');

  await setCurrentStep(args.pipelineRunId, args.type);

  await wakeMastersForProject({
    projectId: args.projectId,
    issueId: args.issueId,
    status: AUTONOMOUS_ENTRY_STATUS,
  });

  return { jobId: insertedId };
}
