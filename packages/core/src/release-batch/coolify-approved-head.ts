// A Coolify deploy builds the branch head, never a commit it is told, so a landing after the approval is refused before the deploy (ISS-2152).

import { desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { releaseApprovals } from '../db/schema-release-ledger.js';
import { resolveSourceHost } from '../integrations/source-host/index.js';
import { ownReleaseDiff } from './approved-head-descendant.js';
import { mergeStepsOf } from './change-request-roster.js';
import { deployCommitOf } from './deploy-once.js';
import { refuseRelease } from './refuse.js';

async function approvedCommitOf(runId: string) {
  const [latest] = await db
    .select({
      id: releaseApprovals.id,
      decision: releaseApprovals.decision,
      commit: releaseApprovals.evidenceCommit,
      note: releaseApprovals.note,
    })
    .from(releaseApprovals)
    .where(eq(releaseApprovals.runId, runId))
    .orderBy(desc(releaseApprovals.requestedAt), desc(releaseApprovals.id))
    .limit(1);
  if (latest?.decision !== 'approved' || !latest.commit) return null;
  return { id: latest.id, commit: latest.commit.toLowerCase(), note: latest.note };
}

async function acceptedDescendant(
  projectId: string,
  approval: { id: string; commit: string; note: string | null },
  head: string,
): Promise<string | null> {
  let diff: Awaited<ReturnType<typeof ownReleaseDiff>>;
  try {
    diff = await ownReleaseDiff(
      await resolveSourceHost(projectId, 'kernel'),
      approval.commit,
      head,
    );
  } catch (err) {
    return `the approved commit could not be compared with the head: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (!diff.own) return diff.why;
  const said = `Deploy head ${head} accepted over the approved commit ${approval.commit}: a descendant whose diff is the release's own ${diff.files.join(', ')}.`;
  if (!approval.note?.includes(head)) {
    await db
      .update(releaseApprovals)
      .set({ note: approval.note ? `${approval.note}\n${said}` : said })
      .where(eq(releaseApprovals.id, approval.id));
  }
  return null;
}

export async function assertHeadIsApproved(args: {
  projectId: string;
  runId: string;
  bindingIds: readonly string[];
}): Promise<void> {
  const [run] = await db
    .select({ metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, args.runId))
    .limit(1);
  if (mergeStepsOf(run?.metadata)) return;
  const approval = await approvedCommitOf(args.runId);
  if (!approval) return;
  const approved = approval.commit;
  for (const bindingId of args.bindingIds) {
    const { commit: head, why } = await deployCommitOf(args.projectId, bindingId);
    if (!head) {
      throw refuseRelease(
        'RELEASE_DEPLOY_HEAD_UNKNOWN',
        `release run ${args.runId} was approved at ${approved.slice(0, 7)}, but the head of the branch deploy binding ${bindingId} builds from cannot be read (${why ?? 'no reason given'}), so nothing says the deploy would build the approved commit. Nothing was sent. Declare the binding's environment deploysFrom and make the source host readable, then deploy.`,
        '/pipelineRunId',
      );
    }
    if (head !== approved) {
      const notOwn = await acceptedDescendant(args.projectId, approval, head);
      if (notOwn === null) continue;
      throw refuseRelease(
        'RELEASE_DEPLOY_HEAD_MOVED',
        `release run ${args.runId} was approved at ${approved.slice(0, 7)}, but the branch deploy binding ${bindingId} builds from is at ${head.slice(0, 7)} now: a Coolify deploy builds the branch head and takes no commit, so it would put ${head.slice(0, 7)} on production, which nobody approved (${notOwn}), and the run would abort. Nothing was sent. A landing between approval and deploy changes what is built: hold landings on that branch from approval until the deploy is confirmed. Now ask a new approval for this run at ${head.slice(0, 7)} (POST /api/projects/${args.projectId}/release-batches/${args.runId}/approvals), or move the branch back to ${approved.slice(0, 7)}, then deploy.`,
        '/pipelineRunId',
      );
    }
  }
}
