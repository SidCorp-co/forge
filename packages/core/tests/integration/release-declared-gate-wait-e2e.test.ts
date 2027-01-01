/**
 * ISS-841 c4: the deploy waits for the declared check to finish, on a faked clock.
 * ISS-2279 c51 (FB-1481): a cut answers inside its own bound while the check still runs.
 *
 * @direct-test-of packages/core/src/release-batch/declared-gate.ts
 * @direct-test-of packages/core/src/release-batch/gate-check-sentence.ts
 * @direct-test-of packages/core/src/release-batch/same-cut.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { RefusalError } from '../../src/lib/refusal.js';
import { runCoolifyDeploy } from '../../src/release-batch/coolify-commands.js';
import { gateClock } from '../../src/release-batch/declared-gate.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, rows, truncateAll } from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';
import {
  declareGate,
  fakeCoolify,
  landOnProduction,
  releaseWorld,
  seedProductionDeployTrigger,
  verdictComment,
} from '../helpers/release-world.js';

const gateHost = vi.hoisted(() => ({
  on: false,
  head: 'f1bb20e6d3a94c0e8b71a2c5d4e9f0a1b2c3d4e5',
  checks: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>();
  const planted = {
    provider: 'github',
    fullName: 'acme/test-project',
    branchHead: async () => gateHost.head,
    readCommit: async (ref: string) => ({
      sha: ref,
      message: 'a commit',
      committedAt: new Date().toISOString(),
    }),
    readChecks: async (sha: string) => gateHost.checks.map((c) => ({ ...c, headSha: sha })),
  };
  return {
    ...real,
    resolveSourceHost: (...args: Parameters<typeof real.resolveSourceHost>) =>
      gateHost.on ? Promise.resolve(planted as never) : real.resolveSourceHost(...args),
  };
});

const SERVING = '33637c612ef15be6f924520c0d201a0889d8ed7e';
const APP = { id: 't-app', label: 'App', resourceUuid: 'app-uuid' };

let projectId: string;
let ownerId: string;
let deploys = 0;
const coolify = fakeCoolify();
const fx = releaseWorld(() => ({ projectId, ownerId }));
const { insertIssue } = fx;

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser()).id;
  projectId = (await createTestProject(ownerId)).id;
  coolify.applications.clear();
  await fx.declareProduction({ baseUrl: coolify.url(), targets: [APP] });
  await seedProductionDeployTrigger(projectId, ownerId, 'on-land');
  await landOnProduction(projectId, ownerId);
  serve(SERVING);
  await fx.seedReleaseRunner();
});

function serve(commit: string): void {
  fx.serve(commit);
  deploys += 1;
  coolify.deployed(
    APP.resourceUuid,
    `dep-${deploys}`,
    commit,
    new Date(Date.UTC(2026, 8, 29, 0, deploys)).toISOString(),
  );
}

function verdictBlock(criterion: number, verdict: string, at = `runtime: ${SERVING}`): string {
  return [
    `criterion: ${criterion}`,
    `verdict: ${verdict}`,
    at,
    'evidence: judge-evidence.txt',
    'why: exercised directly',
    'judge: qa',
    'judge-from: inherited',
  ].join('\n');
}

async function heldRow(verdict = 'skipped'): Promise<string> {
  const id = await insertIssue('awaiting_release', undefined, true, ['a', 'b']);
  const landing = JSON.stringify({ landing: { head: 'dce6f354c', deployment: SERVING } });
  await db.execute(sql`UPDATE issues SET session_context = ${landing}::jsonb WHERE id = ${id}`);
  await fx.postVerdict(id, verdictComment([verdictBlock(1, verdict), verdictBlock(2, 'pass')]));
  return id;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function fakeGateClock(onPoll: (poll: number) => void = () => undefined): { sleeps: number[] } {
  let offset = 0;
  const sleeps: number[] = [];
  vi.spyOn(gateClock, 'now').mockImplementation(() => new Date(Date.now() + offset));
  vi.spyOn(gateClock, 'sleep').mockImplementation(async (ms: number) => {
    offset += ms;
    sleeps.push(ms);
    onPoll(sleeps.length);
  });
  return { sleeps };
}

const GATE = { type: 'github-check', name: 'gate' } as const;
const run = (conclusion: string | null, status = 'completed') => ({
  id: '9001',
  name: 'gate',
  app: 'github-actions',
  status,
  conclusion,
  detailsUrl: 'https://github.example/acme/test-project/actions/runs/9001',
  startedAt: '2026-10-30T10:21:05Z',
  completedAt: status === 'completed' ? '2026-10-30T10:25:00Z' : null,
});
const running = () => run(null, 'in_progress');
const openDebts = () =>
  rows<{ detail: string }>(sql`
    SELECT detail FROM delivery_debts WHERE project_id = ${projectId} AND cleared_at IS NULL`);

async function claimedThenAsk(then: Array<Record<string, unknown>>): Promise<string> {
  const id = await heldRow('pass');
  gateHost.checks = [run('success')];
  const cut = await fx.claim([id]);
  gateHost.checks = then;
  return cut.runId;
}

const refusalOf = async (runId: string): Promise<RefusalError | null> => {
  const err = await runCoolifyDeploy({ projectId, pipelineRunId: runId }).then(
    () => null,
    (e: unknown) => e,
  );
  return err instanceof RefusalError ? err : null;
};

describe('the release deploy waits for the declared gate check to finish', () => {
  beforeEach(async () => {
    gateHost.on = true;
    gateHost.checks = [];
    await declareControls(projectId, ownerId, {
      gates: { profile: 'strict', overrides: { release_approval: 'off' } },
    });
    await declareGate(projectId, GATE);
  });

  afterAll(() => {
    gateHost.on = false;
  });

  it('deploys with no debt once a check that was still running finishes green', async () => {
    const runId = await claimedThenAsk([running()]);
    const clock = fakeGateClock((poll) => {
      if (poll === 3) gateHost.checks = [run('success')];
    });

    const err = await refusalOf(runId);

    expect(clock.sleeps).toEqual([15_000, 15_000, 15_000]);
    expect(err?.refusals.map((r) => r.code) ?? []).not.toContain('RELEASE_GATE_CHECK_PENDING');
    expect(await openDebts()).toHaveLength(0);
  });

  it('refuses a check that never completes within its timeout, naming the seconds waited', async () => {
    await declareGate(projectId, { ...GATE, timeoutSeconds: 60 });
    const runId = await claimedThenAsk([running()]);
    const clock = fakeGateClock();

    const err = await refusalOf(runId);

    expect(clock.sleeps).toHaveLength(4);
    expect(err?.refusals[0]?.code).toBe('RELEASE_GATE_CHECK_PENDING');
    expect(err?.refusals[0]?.detail).toContain('after waiting 60 seconds');
  });

  it('does not wait for a red check, nor where the timeout is 0', async () => {
    const runId = await claimedThenAsk([run('failure')]);
    const clock = fakeGateClock();
    expect((await refusalOf(runId))?.refusals[0]?.code).toBe('RELEASE_GATE_CHECK_RED');

    await declareGate(projectId, { ...GATE, timeoutSeconds: 0 });
    gateHost.checks = [running()];
    expect((await refusalOf(runId))?.refusals[0]?.code).toBe('RELEASE_GATE_CHECK_PENDING');
    expect(clock.sleeps).toEqual([]);
  });

  it('where the gate advises, records no debt for a check that finishes green while it waits', async () => {
    await declareGate(projectId, GATE, 'yolo');
    const runId = await claimedThenAsk([running()]);
    fakeGateClock((poll) => {
      if (poll === 2) gateHost.checks = [run('success')];
    });

    await refusalOf(runId);

    expect(await openDebts()).toHaveLength(0);
  });

  it('where the gate advises, records one debt naming the seconds waited for a check that never completes', async () => {
    await declareGate(projectId, { ...GATE, timeoutSeconds: 30 }, 'yolo');
    const runId = await claimedThenAsk([running()]);
    fakeGateClock();

    await refusalOf(runId);

    const debts = await openDebts();
    expect(debts).toHaveLength(1);
    expect(debts[0]?.detail).toContain('after waiting 30 seconds');
  });
  it('a check that never reports names the seconds waited, not the report window (ISS-841 c4)', async () => {
    await declareGate(projectId, { ...GATE, timeoutSeconds: 30 }, 'yolo');
    const runId = await claimedThenAsk([]);
    fakeGateClock();

    await refusalOf(runId);

    const debts = await openDebts();
    expect(debts).toHaveLength(1);
    expect(debts[0]?.detail).toContain('after waiting 30 seconds');
    expect(debts[0]?.detail).not.toContain('waited for up to');
  });

  it('the cut itself waits for a running check and is cut, with no debt, once it ends green (ISS-841 c4)', async () => {
    await declareGate(projectId, GATE, 'yolo');
    const id = await heldRow('pass');
    gateHost.checks = [running()];
    const clock = fakeGateClock((poll) => {
      if (poll === 2) gateHost.checks = [run('success')];
    });

    const cut = await fx.claim([id]);

    expect(cut.runId).toBeTruthy();
    expect(clock.sleeps).toEqual([15_000, 10_000]);
    expect(await openDebts()).toHaveLength(0);
  });

  it('a cut asked twice while the check still runs answers each inside 30 seconds and opens no run', async () => {
    const id = await heldRow('pass');
    gateHost.checks = [running()];
    const clock = fakeGateClock();
    const { createReleaseBatch } = await import('../../src/release-batch/create.js');
    const cut = () =>
      createReleaseBatch({ projectId, issueIds: [id], userId: ownerId }).then(
        () => null,
        (e: unknown) => (e instanceof RefusalError ? e : null),
      );

    for (const asked of [await cut(), await cut()]) {
      expect(asked?.refusals[0]?.code).toBe('RELEASE_GATE_CHECK_PENDING');
      expect(asked?.refusals[0]?.detail).toContain('is still running on commit');
      expect(asked?.refusals[0]?.detail).toContain('ask again once it passes');
    }
    expect(clock.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(2 * 30_000);
    expect(clock.sleeps.slice(0, 2).reduce((a, b) => a + b, 0)).toBeLessThan(30_000);
    const opened = await rows(sql`
      SELECT id FROM pipeline_runs WHERE project_id = ${projectId} AND release_version IS NOT NULL`);
    expect(opened).toEqual([]);
  });

  it('two cuts asked together for one roster while the check runs answer with one release once it ends green (ISS-2279 c51)', async () => {
    const id = await heldRow('pass');
    gateHost.checks = [running()];
    fakeGateClock((poll) => {
      if (poll === 2) gateHost.checks = [run('success')];
    });
    const { createReleaseBatch } = await import('../../src/release-batch/create.js');
    const cut = () => createReleaseBatch({ projectId, issueIds: [id], userId: ownerId });

    const [first, second] = await Promise.all([cut(), cut()]);

    expect(second.runId).toBe(first.runId);
    expect(second.version).toBe(first.version);
    const opened = await rows<{ status: string; release_version: string }>(sql`
      SELECT status, release_version FROM pipeline_runs
       WHERE project_id = ${projectId} AND release_version IS NOT NULL`);
    expect(opened).toEqual([{ status: 'running', release_version: first.version }]);
    expect(await openDebts()).toHaveLength(0);
  });
});
