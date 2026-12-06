/**
 * The last run of a named Actions workflow (ISS-1655), over a planted repository client: a red run
 * names each failed job with the check-run id `checkLog` takes and the step it failed at, a green one
 * reads no jobs, and a repository without the workflow answers null rather than a failure.
 */

import { describe, expect, it } from 'vitest';
import { GitHubReadError, type GitHubRepoClient } from './client.js';
import { readLastWorkflowRun } from './workflow-runs.js';

const SHA = 'A'.repeat(40);

function repo(runs: Record<string, unknown> | null, jobs: unknown[] = []) {
  const asked: string[] = [];
  const client = {
    fullName: 'acme/forge',
    async get<T>(path: string): Promise<T> {
      asked.push(path);
      if (path.includes('/actions/workflows/')) {
        if (runs === null) throw new GitHubReadError(404, `GET ${path} returned HTTP 404`);
        return { workflow_runs: [runs] } as T;
      }
      return { jobs } as T;
    },
  } as unknown as GitHubRepoClient;
  return { client, asked };
}

const args = { workflow: 'runner-autorelease.yml', branch: 'dev' };

describe('readLastWorkflowRun', () => {
  it('names each failed job, its check-run id and the step it failed at', async () => {
    const { client, asked } = repo(
      { id: 9, head_sha: SHA, conclusion: 'failure', html_url: 'https://x/runs/9' },
      [
        { name: 'tag', conclusion: 'success', check_run_url: 'https://api/x/check-runs/1' },
        {
          name: 'release / check',
          conclusion: 'failure',
          check_run_url: 'https://api/x/check-runs/42',
          html_url: 'https://x/job/42',
          steps: [
            { name: 'Install', conclusion: 'success' },
            { name: 'Lockfile sync + fmt + clippy + test', conclusion: 'failure' },
          ],
        },
      ],
    );
    const run = await readLastWorkflowRun(client, args);
    expect(asked[0]).toBe(
      '/repos/acme/forge/actions/workflows/runner-autorelease.yml/runs?branch=dev&status=completed&per_page=1',
    );
    expect(run).toMatchObject({ commit: SHA.toLowerCase(), conclusion: 'failure' });
    expect(run?.failedJobs).toEqual([
      {
        name: 'release / check',
        checkRunId: 42,
        step: 'Lockfile sync + fmt + clippy + test',
        url: 'https://x/job/42',
      },
    ]);
  });

  it('reads no jobs for a green run', async () => {
    const { client, asked } = repo({ id: 9, head_sha: SHA, conclusion: 'success' });
    expect((await readLastWorkflowRun(client, args))?.failedJobs).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it('answers null where the repository holds no workflow of that name', async () => {
    expect(await readLastWorkflowRun(repo(null).client, args)).toBeNull();
  });
});
