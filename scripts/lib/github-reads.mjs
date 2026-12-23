// Every read that fails throws `CannotRead`: a gate never reads a failure as none.

import { spawnSync } from 'node:child_process';
import { ROOT } from './gate.mjs';

export class CannotRead extends Error {}

function run(cmd, args) {
  return spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

export function repository() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const r = run('git', ['remote', 'get-url', 'origin']);
  if (r.status !== 0) throw new CannotRead(`git remote get-url origin: ${r.stderr.trim()}`);
  const url = r.stdout.trim();
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!m)
    throw new CannotRead(
      `cannot tell which GitHub repository origin is (${url}); set GITHUB_REPOSITORY`,
    );
  return m[1];
}

export function ghReader(repo) {
  const api = (args) => {
    const r = run('gh', ['api', ...args]);
    if (r.error) throw new CannotRead(`gh could not be run: ${r.error.message}`);
    if (r.status !== 0)
      throw new CannotRead(`gh api ${args.join(' ')}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  };
  const cache = new Map();
  return {
    fresh() {
      cache.clear();
    },
    rerun(runId) {
      api(['-X', 'POST', `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`]);
    },
    checkRuns(sha) {
      if (!cache.has(sha)) {
        cache.set(
          sha,
          api([`repos/${repo}/commits/${sha}/check-runs?per_page=100`]).check_runs ?? [],
        );
      }
      return cache.get(sha);
    },
    checkRunsNamed: (sha, name) =>
      api([`repos/${repo}/commits/${sha}/check-runs?check_name=${name}&per_page=100`]).check_runs ??
      [],
    runs: (sha) =>
      api([`repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=50`])
        .workflow_runs ?? [],
    jobs: (runId) =>
      api([`repos/${repo}/actions/runs/${runId}/jobs?per_page=100&filter=latest`]).jobs ?? [],
    dispatch(branch) {
      api([
        '-X',
        'POST',
        `repos/${repo}/actions/workflows/ci.yml/dispatches`,
        '-f',
        `ref=${branch}`,
        '-f',
        `inputs[base]=${branch}`,
        '-f',
        'inputs[suite]=whole',
      ]);
    },
  };
}
