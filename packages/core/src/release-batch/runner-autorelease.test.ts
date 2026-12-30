/**
 * ISS-1655: runner-autorelease runs after the merge, and four red runs on 2026-12-06 stood seven
 * hours with nothing reading them, so no runner release was published. The release cut reads its
 * last run on the branch it releases and, where it ended red, its prompt says so naming the failing
 * test; a green last run says nothing.
 */

import { describe, expect, it } from 'vitest';
import type { CheckLog, HostWorkflowRun, SourceHost } from '../integrations/source-host/index.js';
import type { ReleasePath } from '../project-config/index.js';
import type { ReleasePlan } from './plan.js';
import { buildReleaseBatchPrompt } from './prompt.js';
import {
  failingTestsOf,
  RUNNER_RELEASE_WORKFLOW,
  readRunnerAutoreleaseLine,
} from './runner-autorelease.js';

const TEST = 'master_skill::tests::the_skill_reads_its_methods_from_the_core_it_talks_to';
const COMMIT = '5df3cc96d2'.padEnd(40, '0');

/** The tail of a red `release / check` log as GitHub Actions serves it, timestamps and all. */
const RED_LOG = [
  `2026-12-06T15:54:01.1000000Z test ${TEST} ... FAILED`,
  '2026-12-06T15:54:01.2000000Z test master_skill::tests::the_skill_fits ... ok',
  '2026-12-06T15:54:02.0000000Z failures:',
  `2026-12-06T15:54:02.0000000Z ---- ${TEST} stdout ----`,
  '2026-12-06T15:54:02.0000000Z forge-master-skill.md is 10043 bytes, over the 10000 cap',
  '2026-12-06T15:54:02.0000000Z failures:',
  `2026-12-06T15:54:02.0000000Z     ${TEST}`,
  '2026-12-06T15:54:02.0000000Z test result: FAILED. 811 passed; 1 failed; 0 ignored',
].join('\n');

const run = (over: Partial<HostWorkflowRun> = {}): HostWorkflowRun => ({
  workflow: RUNNER_RELEASE_WORKFLOW,
  branch: 'dev',
  commit: COMMIT,
  conclusion: 'success',
  url: 'https://host.example/acme/forge/actions/runs/1',
  completedAt: '2026-12-06T22:40:00Z',
  failedJobs: [],
  ...over,
});

const RED = run({
  conclusion: 'failure',
  failedJobs: [
    {
      name: 'release / check',
      checkRunId: 77,
      step: 'Lockfile sync + fmt + clippy + test',
      url: null,
    },
  ],
});

/** A host whose last run of the workflow is planted, and whose job log is `log`. */
function host(last: HostWorkflowRun | null, log: string | null = RED_LOG) {
  const asked: { workflow: string; branch: string }[] = [];
  const fake = {
    async lastWorkflowRun(args: { workflow: string; branch: string }) {
      asked.push(args);
      return last;
    },
    async checkLog({ checkRunId }: { checkRunId: number }): Promise<CheckLog> {
      return {
        checkRunId,
        name: 'release / check',
        app: 'actions',
        status: 'completed',
        conclusion: 'failure',
        detailsUrl: null,
        summary: null,
        log,
        truncated: true,
        refusal: log === null ? 'the log has expired' : null,
      };
    },
  } as unknown as SourceHost;
  return { asked, deps: { host: async () => fake } };
}

describe('a red last runner-autorelease run is said, naming the failing test (ISS-1655 criterion 1)', () => {
  it('reads the last run on the branch the release cuts from, and names the failing test', async () => {
    const { asked, deps } = host(RED);
    const line = await readRunnerAutoreleaseLine('p1', 'dev', deps);
    expect(asked).toEqual([{ workflow: RUNNER_RELEASE_WORKFLOW, branch: 'dev' }]);
    expect(line).toContain('runner-autorelease');
    expect(line).toContain('ended failure');
    expect(line).toContain(`\`${TEST}\``);
    expect(line).toContain(COMMIT.slice(0, 12));
    expect(line).toContain('reach no box');
  });

  it('names the failed job and step where the log names no test', async () => {
    const { deps } = host(RED, null);
    const line = await readRunnerAutoreleaseLine('p1', 'dev', deps);
    expect(line).toContain('`release / check`');
    expect(line).toContain('Lockfile sync + fmt + clippy + test');
    expect(line).not.toContain('failing test');
  });

  it('puts the line in the release prompt the run reads', async () => {
    const { deps } = host(RED);
    const text = await promptWith(await readRunnerAutoreleaseLine('p1', 'dev', deps));
    expect(text).toContain(`\`${TEST}\``);
    expect(text.indexOf(TEST)).toBeLessThan(text.indexOf('### How you reach Forge'));
  });

  it('says a host that fails the read as unread, never as green', async () => {
    const deps = {
      host: async () =>
        ({
          lastWorkflowRun: async () => {
            throw new Error('GET runs returned HTTP 502');
          },
        }) as unknown as SourceHost,
    };
    const line = await readRunnerAutoreleaseLine('p1', 'dev', deps);
    expect(line).toContain('could not read');
    expect(line).toContain('HTTP 502');
  });
});

describe('a green last runner-autorelease run adds no line (ISS-1655 criterion 2)', () => {
  it('says nothing for a green last run', async () => {
    const { deps } = host(run());
    const line = await readRunnerAutoreleaseLine('p1', 'dev', deps);
    expect(line).toBe('');
    expect(await promptWith(line)).not.toContain('runner-autorelease');
  });

  it('says nothing where the repository has no such workflow, or no host to read it through', async () => {
    expect(await readRunnerAutoreleaseLine('p1', 'dev', host(null).deps)).toBe('');
    expect(await readRunnerAutoreleaseLine('p1', null, host(RED).deps)).toBe('');
  });
});

describe('failingTestsOf', () => {
  it('reads each failed test once, from cargo and vitest logs, timestamps stripped', () => {
    expect(failingTestsOf(RED_LOG)).toEqual([TEST]);
    expect(failingTestsOf(' FAIL  src/a.test.ts > the cut > reads it\n✓ ok')).toEqual([
      'src/a.test.ts > the cut > reads it',
    ]);
    expect(failingTestsOf('test result: ok. 3 passed')).toEqual([]);
  });
});

const path = { defaultBranch: 'dev', production: null, crossing: null } as unknown as ReleasePath;
const plan: ReleasePlan = {
  channels: [],
  externalSites: [],
  releaseRunnerLabel: null,
  procedure: null,
};

function promptWith(runnerAutorelease: string): Promise<string> {
  return buildReleaseBatchPrompt({
    runId: 'run-1',
    projectId: 'project-1',
    defaultBranch: 'dev',
    path,
    plan,
    releaseRunnerPreferenceMet: true,
    issues: [{ id: 'i1', displayId: 'ISS-1', title: 'One', markedCommit: null }],
    runnerAutorelease,
  });
}
