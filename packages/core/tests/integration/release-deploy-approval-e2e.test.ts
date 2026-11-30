/**
 * ISS-1506 (FB-891, sidpeak v0.51.0): on a project whose release needs an approval, a production
 * deploy through the coolify deploy door answered `dispatched: true, pendingHumanConfirm: false` for
 * a run nobody approved, and only `finish` refused RELEASE_APPROVAL_REQUIRED, after it was live.
 * The door refuses by name, before anything is dispatched, by the rule `finish` holds
 * (`approvals.ts:assertApprovalAllowsAttempt`); an approved release deploys as before.
 *
 * @direct-test-of packages/core/src/release-batch/coolify-commands.ts
 * @direct-test-of packages/core/src/release-batch/approvals.ts
 * @direct-test-of packages/core/src/integration-door/coolify-routes.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { registerAllIntegrations, releaseWorld } from '../helpers/release-world.js';

const COMMIT = 'de7ccf81'.padEnd(40, '0');
const APP = { id: 't-app', label: 'App', resourceUuid: 'app-uuid' };

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/sidpeak',
    branchHead: async () => COMMIT,
  }),
}));

const dispatches = vi.hoisted(() => ({ mock: { calls: [] as unknown[] } }));
vi.mock('../../src/integrations/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/integrations/index.js')>();
  return {
    ...real,
    enqueueOutboundDispatch: (...args: Parameters<typeof real.enqueueOutboundDispatch>) => {
      dispatches.mock.calls.push(args);
      return real.enqueueOutboundDispatch(...args);
    },
  };
});

let projectId = '';
let ownerId = '';
let token = '';
let bindingId = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();
  const { boss } = await import('../../src/queue/boss.js');
  const { INTEGRATIONS_QUEUE_NAME } = await import('../../src/queue/names.js');
  await boss.createQueue(INTEGRATIONS_QUEUE_NAME);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  dispatches.mock.calls.length = 0;
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  await db.execute(sql`UPDATE users SET display_name = 'Sid' WHERE id = ${ownerId}`);
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  // production deploys on request: a release run's production deploy parks for a person's confirm
  bindingId = await fx.declareProduction(
    { baseUrl: 'http://coolify.invalid', targets: [APP] },
    'none',
  );
  await fx.seedReleaseRunner();
});

type Doc = Record<string, unknown>;
const deploy = (body: unknown) =>
  api(token, 'POST', `/api/projects/${projectId}/integrations/coolify/deploy`, body);
const set = (path: string, value: unknown) =>
  db.execute(sql`
    UPDATE project_config_documents
       SET document = jsonb_set(document, ${path}::text[], ${JSON.stringify(value)}::jsonb)
     WHERE project_id = ${projectId}`);
const requireApproval = () => set('{release,approval,required}', true);
const deployOnLand = () => set('{environments,live,deployment,trigger}', 'on-land');
const sent = (): number => dispatches.mock.calls.length;

describe('the coolify deploy door on a project requiring release approval', () => {
  it('refuses a release run with no approval by name and dispatches nothing', async () => {
    await requireApproval();
    const cut = await fx.claim([await fx.insertIssue()]);
    const res = await deploy({ pipelineRunId: cut.runId });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('RELEASE_APPROVAL_REQUIRED');
    expect(sent()).toBe(0);
  });

  it('refuses a run-less production deploy though production deploys on land, naming the approval and who gives it', async () => {
    await requireApproval();
    await deployOnLand();
    const res = await deploy({ integrationId: bindingId });
    expect(res.status).toBe(422);
    const text = JSON.stringify(res.body);
    expect(text).toContain('RELEASE_APPROVAL_REQUIRED');
    expect(text).toContain('an admin');
    expect(text).toContain(`/api/projects/${projectId}/release-batches`);
    expect(sent()).toBe(0);
  });

  it('deploys a release run an admin approved, as before', async () => {
    await requireApproval();
    const cut = await fx.claim([await fx.insertIssue()]);
    await db.execute(sql`
      INSERT INTO release_approvals (project_id, run_id, requested_by_user, evidence_commit, evidence_reading, decision, decided_by_user, decided_at)
      VALUES (${projectId}, ${cut.runId}, ${ownerId}, ${COMMIT}, 'GET /api/health 200', 'approved', ${ownerId}, now())`);
    const res = await deploy({ pipelineRunId: cut.runId });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect(res.body as Doc).toMatchObject({ pendingHumanConfirm: true });
  });

  it('leaves a project that does not require approval deploying run-less on land', async () => {
    await deployOnLand();
    const res = await deploy({ integrationId: bindingId });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect(res.body as Doc).toMatchObject({ dispatched: true, pendingHumanConfirm: false });
    expect(sent()).toBe(1);
  });
});
