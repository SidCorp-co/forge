// A deploy that breaks health, smoke or Sentry within about ten minutes opens an URGENT hotfix issue
// at once (ISS-1638, owner 2026-12-06, REQ-122 BC-12): the break is repaired forward, never undone.
// `critical` is the first rank of `issues/dispatch-order.ts`, so the hotfix pre-empts the scope
// builder's queue; its detector key is the run, so a break read twice files it once.

import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues, pipelineRuns } from '../db/schema.js';
import { createIssue } from '../issues/index.js';

export const DEPLOY_BREAK_WINDOW_MINUTES = 10;

/** The hotfix a broken deploy opens: the issue's id, and whether this call filed it or found it. */
export async function openDeployBreakHotfix(input: {
  projectId: string;
  runId: string;
  what: string;
  why: string;
}): Promise<{ issueId: string; filed: boolean }> {
  const [author] = await db
    .select({ id: issues.createdById })
    .from(issues)
    .where(eq(issues.releaseBatchRunId, input.runId))
    .limit(1);
  if (!author) {
    throw new Error(
      `deploy break on run ${input.runId} (${input.what}) cannot open its hotfix: no issue is rostered on the run to author it, so nobody would own the repair`,
    );
  }
  const made = await createIssue(
    {
      projectId: input.projectId,
      title: `Repair forward: ${input.what}`,
      description: [
        `A deploy broke ${input.what} within ${DEPLOY_BREAK_WINDOW_MINUTES} minutes of going out (run ${input.runId}).`,
        input.why,
        'Repair forward: fix what broke and deploy again. Nothing is rolled back and no shared branch is reverted.',
        '## Acceptance criteria\n1. Health is green, smoke passes and no new Sentry errors appear for about 10 minutes after the repaired deploy.',
      ].join('\n\n'),
      priority: 'critical',
      category: 'bug',
      status: 'open',
      detectorKey: `deploy-break/${input.runId}`,
    },
    {
      createdById: author.id,
      createdByDeviceId: null,
      createdVia: 'system',
      actor: { type: 'user', id: author.id, agency: 'agent' },
    },
  );
  return made.deduped
    ? { issueId: made.existingIssueId, filed: false }
    : { issueId: made.issue.id, filed: true };
}

/** The same for a run that knows only itself: the hotfix lands in the run's project. */
export async function openDeployBreakHotfixForRun(
  runId: string,
  target: string,
  why: string,
): Promise<{ issueId: string; filed: boolean }> {
  const [run] = await db
    .select({ projectId: pipelineRuns.projectId })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run)
    throw new Error(`deploy break: run ${runId} is not on record, so its hotfix has no project`);
  return openDeployBreakHotfix({
    projectId: run.projectId,
    runId,
    what: `the deploy of target \`${target}\``,
    why,
  });
}
