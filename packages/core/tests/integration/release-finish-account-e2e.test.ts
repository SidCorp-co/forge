/**
 * ISS-1334 (FB-744, 2026-11-18): the release brief told its run to say the tag and what it read "in
 * what you record", and no door took prose: `finish` took `commit` and `sites` and refused `summary`
 * with "Unrecognized key", so the run wrote its account as a comment on each roster issue. `finish`
 * now takes the account as `note`, the release page shows it in one place, and a key finish does not
 * take is refused naming `note` as where the prose goes. Through the app's own doors, against real
 * Postgres, Coolify stubbed (`http://coolify.invalid`).
 *
 * @direct-test-of packages/core/src/release-batch/ended-finish.ts
 * @direct-test-of packages/core/src/release-batch/finish-body.ts
 * @direct-test-of packages/core/src/release-batch/run-account.ts
 * @direct-test-of packages/core/src/release-batch/routes.ts
 * @direct-test-of packages/core/src/release-batch/release-read-views.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import {
  registerAllIntegrations,
  releaseWorld,
  seedDeployBinding,
  seedProjectDocument,
} from '../helpers/release-world.js';

const COMMIT = 'a7c0ffee'.padEnd(40, '0');
const ACCOUNT =
  'Tagged v0.2.0 on de7ccf81 and pushed it; read the repo release script and the deploy workflow; the release-runner preference was honoured.';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/shop',
    branchHead: async () => COMMIT,
  }),
}));

let projectId = '';
let ownerId = '';
let token = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  const binding = await seedDeployBinding(projectId, ownerId, {
    baseUrl: 'http://coolify.invalid',
    targets: [{ id: 't-shop', label: 'shop', resourceUuid: 'shop-uuid' }],
  });
  await seedProjectDocument(projectId, ownerId, {
    defaultBranch: 'main',
    promotions: [{ from: 'main', to: 'production', via: 'merge' }],
    environments: {
      live: {
        tier: 'production',
        deploysFrom: 'production',
        deployment: { binding, trigger: 'on-request' },
        url: 'https://shop.example.test',
      },
    },
  });
  await fx.seedReleaseRunner();
});

const send = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

/** An issue at the gate whose one live criterion passed at its commit, so a release closes it (ISS-1583). */
const judged = () => fx.judgedRow(COMMIT, new Date(Date.now() - 60_000).toISOString());

async function cut(): Promise<{ runId: string; version: string; issueId: string }> {
  const issueId = await judged();
  const { runId, version } = await fx.claim([issueId]);
  await withKernelMarker(db, (tx) =>
    tx.execute(
      sql`UPDATE jobs SET status = 'done', finished_at = now() WHERE pipeline_run_id = ${runId}`,
    ),
  );
  // the job deployed before it ended: a done job that deployed nothing finishes nothing (ISS-2403 c16)
  await db.execute(sql`
    INSERT INTO release_attempts (run_id, stage, idempotency_key, verdict)
    VALUES (${runId}, 'deploy', 'deployed-by-its-job', 'ok')`);
  return { runId, version: String(version), issueId };
}

const accountOf = async (version: string) => {
  const res = await send('GET', `/releases/${version}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { release: { account?: string | null } }).release.account;
};

describe('a release run’s account goes on its finish and shows on its page (ISS-1334)', () => {
  it('refuses a key finish does not take, naming `note` as where the prose goes', async () => {
    const { runId, version } = await cut();

    const res = await send('POST', `/release-batches/${runId}/finish`, {
      commit: COMMIT,
      summary: ACCOUNT,
    });

    expect(res.status).toBe(400);
    const said = JSON.stringify(res.body);
    expect(said).toContain('summary');
    expect(said).toContain('Any other prose goes in `note`');
    expect(await accountOf(version)).toBeNull();
  });

  it('takes the account as `note`, shows it on the release page, and closes the release', async () => {
    const { runId, version, issueId } = await cut();

    const res = await send('POST', `/release-batches/${runId}/finish`, {
      commit: COMMIT,
      note: ACCOUNT,
    });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    const { finishReleaseBatch } = await import('../../src/release-batch/finish.js');
    await finishReleaseBatch(runId, { type: 'user', id: ownerId, agency: 'agent' });

    expect(await accountOf(version)).toBe(ACCOUNT);
    expect(await fx.stored(issueId)).toMatchObject({ status: 'closed' });
  });

  it('shows the account a release recorded by hand took, in the same place', async () => {
    const issueId = await judged();
    const account = 'Deployed 1.4.0 through the integration and watched /api/version report it.';
    const res = await send('POST', '/release-records', {
      issueIds: [issueId],
      version: '1.4.0',
      account,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await accountOf('1.4.0')).toBe(account);
  });
});

async function finished(body: Record<string, unknown>) {
  const { registerReleaseBatchFinish } = await import('../../src/release-batch/finish-job.js');
  await registerReleaseBatchFinish();
  const { runId, version } = await cut();
  const res = await send('POST', `/release-batches/${runId}/finish`, body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  await vi.waitFor(
    async () => {
      const state = await send('GET', `/release-batches/${runId}/state`);
      expect(state.body).toMatchObject({ runStatus: 'completed', finish: { state: 'finished' } });
    },
    { timeout: 30_000, interval: 250 },
  );
  return { runId, version };
}

const finish = (runId: string, body: unknown) =>
  send('POST', `/release-batches/${runId}/finish`, body);
const codeOf = (res: { body: unknown }) => JSON.stringify(res.body);

describe('a finish on a run that already ended is never a silent success (ISS-1352)', () => {
  it('records the note the finished run lacks', async () => {
    const { runId, version } = await finished({ commit: COMMIT });

    const res = await finish(runId, { note: ACCOUNT });

    expect(res.status, codeOf(res)).toBe(200);
    expect(await accountOf(version)).toBe(ACCOUNT);
  });

  it('attaches the commit the finished record lacks', async () => {
    const { runId } = await finished({});

    const res = await finish(runId, { commit: COMMIT });

    expect(res.status, codeOf(res)).toBe(200);
    expect((res.body as { finish: { commit: string } }).finish.commit).toBe(COMMIT);
  });

  it('refuses a second, different note or commit, naming the finish that stands', async () => {
    const { runId, version } = await finished({ commit: COMMIT, note: ACCOUNT });

    const note = await finish(runId, { note: 'Another account.' });
    const commit = await finish(runId, { commit: 'b'.repeat(40) });

    for (const res of [note, commit]) {
      expect(res.status, codeOf(res)).toBe(409);
      expect(codeOf(res)).toContain('RELEASE_FINISH_STANDS');
      expect(codeOf(res)).toContain(COMMIT);
    }
    expect(await accountOf(version)).toBe(ACCOUNT);
  });

  it('answers the same finish sent again, the record already holding all of it', async () => {
    const { runId } = await finished({ commit: COMMIT, note: ACCOUNT });

    const res = await finish(runId, { commit: COMMIT.slice(0, 12), note: ACCOUNT });

    expect(res.status, codeOf(res)).toBe(200);
  });

  it('refuses a finish on a run that ended failed with no finish, writing nothing', async () => {
    const { runId, version } = await cut();
    const { closeRunIfOneShot } = await import('../../src/pipeline/index.js');
    await closeRunIfOneShot(runId, 'failed', { code: 'job_failed', detail: 'its job died' });

    const res = await finish(runId, { commit: COMMIT, note: ACCOUNT });

    expect(res.status, codeOf(res)).toBe(409);
    expect(codeOf(res)).toContain('RELEASE_FINISH_STANDS');
    expect(codeOf(res)).toContain('job_failed');
    expect(await accountOf(version)).toBeNull();
  });
});
