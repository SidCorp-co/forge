// A Coolify deploy builds the head of the branch, never a commit it is told (ISS-2152): the deploy
// call takes a resource uuid and `force` and nothing that names a commit, so a landing between the
// approval and the deploy (sid-sso 0.16.0: approved at 6041be9, a direct landing 5d01f75 moved the
// branch) makes the release build what nobody approved and then abort. Until the deploy can be
// pinned, the one honest act is to refuse before anything is sent, naming both commits and the way on.

import { desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { releaseApprovals } from '../db/schema-release-ledger.js';
import { mergeStepsOf } from './change-request-roster.js';
import { deployCommitOf } from './deploy-once.js';
import { refuseRelease } from './refuse.js';

/** The commit the run's latest approval was given at, where that approval is an approval. */
async function approvedCommitOf(runId: string): Promise<string | null> {
  const [latest] = await db
    .select({ decision: releaseApprovals.decision, commit: releaseApprovals.evidenceCommit })
    .from(releaseApprovals)
    .where(eq(releaseApprovals.runId, runId))
    .orderBy(desc(releaseApprovals.requestedAt), desc(releaseApprovals.id))
    .limit(1);
  if (latest?.decision !== 'approved') return null;
  return latest.commit ? latest.commit.toLowerCase() : null;
}

/**
 * Refuses the release deploy through `bindingIds` when the branch each builds from is no longer at
 * the approved commit. A run with no approved commit, or a head that cannot be read, is left to the
 * gates that already speak for those (`approvals.ts:assertApprovalAllowsAttempt`).
 */
export async function assertHeadIsApproved(args: {
  projectId: string;
  runId: string;
  bindingIds: readonly string[];
}): Promise<void> {
  // a release that merges change requests moves the branch itself, past the head it was approved at
  const [run] = await db
    .select({ metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, args.runId))
    .limit(1);
  if (mergeStepsOf(run?.metadata)) return;
  const approved = await approvedCommitOf(args.runId);
  if (!approved) return;
  for (const bindingId of args.bindingIds) {
    const { commit: head } = await deployCommitOf(args.projectId, bindingId);
    if (head && head !== approved) {
      throw refuseRelease(
        'RELEASE_DEPLOY_HEAD_MOVED',
        `release run ${args.runId} was approved at ${approved.slice(0, 7)}, but the branch deploy binding ${bindingId} builds from is at ${head.slice(0, 7)} now: a Coolify deploy builds the branch head and takes no commit, so it would put ${head.slice(0, 7)} on production, which nobody approved, and the run would abort. Nothing was sent. A landing between approval and deploy changes what is built: hold landings on that branch from approval until the deploy is confirmed. Now ask a new approval for this run at ${head.slice(0, 7)} (POST /api/projects/${args.projectId}/release-batches/${args.runId}/approvals), or move the branch back to ${approved.slice(0, 7)}, then deploy.`,
        '/pipelineRunId',
      );
    }
  }
}
