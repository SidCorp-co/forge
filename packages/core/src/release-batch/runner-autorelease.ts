// The runner's own release workflow runs after the merge, so no gate reads it: four red runs on
// 2026-12-06 stood seven hours and no runner release was published (ISS-1655). A release cut reads
// its last run on the branch it releases, through the project's source host, and a red one is said
// in the release prompt naming the failing test. It holds nothing: the run reads it and says it.

import {
  type HostWorkflowRun,
  resolveSourceHost,
  type SourceHost,
  SourceHostUnavailable,
} from '../integrations/source-host/index.js';

/** The workflow that tags and publishes the runner every box installs (`.github/workflows`). */
export const RUNNER_RELEASE_WORKFLOW = 'runner-autorelease.yml';
const SAID = 'runner-autorelease';
const PASSED = new Set(['success', 'neutral', 'skipped']);
const LOG_LINES = 400;
const TESTS_NAMED = 3;

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/;
const FAILED_TEST = [
  /^test (\S+) \.\.\. FAILED$/, // cargo test
  /^---- (\S+) stdout ----$/, // cargo test, a failure's output
  /^\s*FAIL\s+(\S.*?)\s*$/, // vitest
];

/** The tests a job log names as failed, each once, in the order it names them. Pure. */
export function failingTestsOf(log: string): string[] {
  const named = new Set<string>();
  for (const raw of log.split('\n')) {
    const line = raw.replace(STAMP, '').trimEnd();
    for (const pattern of FAILED_TEST) {
      const hit = pattern.exec(line)?.[1];
      if (hit) named.add(hit);
    }
  }
  return [...named];
}

interface RunnerAutoreleaseDeps {
  host?: (projectId: string) => Promise<SourceHost>;
}

const code = (s: string) => `\`${s}\``;

/** The tests the first failed job's log names; none where it has no log Forge can read. */
async function testsOf(host: SourceHost, run: HostWorkflowRun): Promise<string[]> {
  const job = run.failedJobs.find((j) => j.checkRunId !== null);
  if (!job || job.checkRunId === null) return [];
  try {
    const read = await host.checkLog({ checkRunId: job.checkRunId, lines: LOG_LINES });
    return read.log ? failingTestsOf(read.log) : [];
  } catch {
    // the run's conclusion is said whatever the log read did; the line then names the job and step
    return [];
  }
}

/** The one plain line a red last run is said in. */
function redLine(run: HostWorkflowRun, tests: string[]): string {
  const job = run.failedJobs[0];
  const where = job
    ? ` (job ${code(job.name)}${job.step ? `, step ${code(job.step)}` : ''}${run.url ? `, ${run.url}` : ''})`
    : run.url
      ? ` (${run.url})`
      : '';
  const what =
    tests.length > 0
      ? `, failing test ${tests.slice(0, TESTS_NAMED).map(code).join(', ')}${tests.length > TESTS_NAMED ? ` and ${tests.length - TESTS_NAMED} more` : ''}${where}`
      : where;
  return `The last ${SAID} run on ${code(run.branch)} ended ${run.conclusion ?? 'with no conclusion'} at ${code(run.commit.slice(0, 12))}${what}. No runner release is published until it passes, so the runner changes on ${code(run.branch)} reach no box: say so in your account, and see that an issue owns the fix.`;
}

/**
 * The line the release prompt carries for the last runner release run on `branch`: empty where it
 * ended green, where the repository has no such workflow, or where the project has no source host
 * to read it through; a red run named with its failing test; a read that failed said as unread.
 */
export async function readRunnerAutoreleaseLine(
  projectId: string,
  branch: string | null,
  deps: RunnerAutoreleaseDeps = {},
): Promise<string> {
  if (branch === null) return '';
  let host: SourceHost;
  try {
    host = await (deps.host ?? ((id) => resolveSourceHost(id, 'kernel')))(projectId);
  } catch (err) {
    if (err instanceof SourceHostUnavailable) return '';
    throw err;
  }
  let run: HostWorkflowRun | null;
  try {
    run = await host.lastWorkflowRun({ workflow: RUNNER_RELEASE_WORKFLOW, branch });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return `Forge could not read the last ${SAID} run on ${code(branch)} (${reason}): read it on the host before your account says a runner change reached a box.`;
  }
  if (run === null || PASSED.has(run.conclusion ?? '')) return '';
  return redLine(run, await testsOf(host, run));
}
