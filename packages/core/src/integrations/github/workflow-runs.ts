import type { HostWorkflowRun } from '../source-host/index.js';
import { GitHubReadError, type GitHubRepoClient } from './client.js';

interface RunBody {
  id?: number;
  head_sha?: string;
  conclusion?: string | null;
  html_url?: string | null;
  updated_at?: string | null;
}

interface JobBody {
  name?: string;
  conclusion?: string | null;
  html_url?: string | null;
  check_run_url?: string | null;
  steps?: { name?: string; conclusion?: string | null }[];
}

/** A conclusion that is no failure: what ended well, or was never run. */
const PASSED = new Set(['success', 'neutral', 'skipped']);
const failed = (conclusion: string | null | undefined) =>
  typeof conclusion === 'string' && !PASSED.has(conclusion);

/** The check-run id GitHub's `check_run_url` ends in, which `checkLog` takes; null where it names none. */
const checkRunIdOf = (url: string | null | undefined): number | null => {
  const id = /\/check-runs\/(\d+)$/.exec(url ?? '')?.[1];
  return id ? Number(id) : null;
};

/**
 * The last completed run of one Actions workflow on `branch` (ISS-1655), with each job that failed
 * and the step it failed at; null where the repository holds no workflow by that file name (404) or
 * the workflow completed no run on the branch.
 */
export async function readLastWorkflowRun(
  client: GitHubRepoClient,
  args: { workflow: string; branch: string },
): Promise<HostWorkflowRun | null> {
  const repo = `/repos/${client.fullName}`;
  let runs: { workflow_runs?: RunBody[] };
  try {
    runs = await client.get(
      `${repo}/actions/workflows/${encodeURIComponent(args.workflow)}/runs?branch=${encodeURIComponent(args.branch)}&status=completed&per_page=1`,
    );
  } catch (err) {
    if (err instanceof GitHubReadError && err.phase === 'request' && err.status === 404)
      return null;
    throw err;
  }
  const last = runs.workflow_runs?.[0];
  if (!last?.id || !last.head_sha) return null;
  const conclusion = last.conclusion ?? null;
  const jobs = failed(conclusion)
    ? ((
        await client.get<{ jobs?: JobBody[] }>(
          `${repo}/actions/runs/${last.id}/jobs?filter=latest&per_page=100`,
        )
      ).jobs ?? [])
    : [];
  return {
    workflow: args.workflow,
    branch: args.branch,
    commit: last.head_sha.toLowerCase(),
    conclusion,
    url: last.html_url ?? null,
    completedAt: last.updated_at ?? null,
    failedJobs: jobs
      .filter((j) => failed(j.conclusion))
      .map((j) => ({
        name: j.name ?? '(unnamed job)',
        checkRunId: checkRunIdOf(j.check_run_url),
        step: (j.steps ?? []).find((s) => failed(s.conclusion))?.name ?? null,
        url: j.html_url ?? null,
      })),
  };
}
