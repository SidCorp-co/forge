/**
 * @direct-test-of packages/core/src/release-batch/coolify-commands.ts
 */

import { randomUUID } from 'node:crypto';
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
import {
  registerAllIntegrations,
  releaseWorld,
  seedDeployBinding,
} from '../helpers/release-world.js';

const COMMIT = 'de7ccf81'.padEnd(40, '0');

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
let prodBinding = '';
let stagingBinding = '';
let runId = '';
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

const set = (path: string, value: unknown) =>
  db.execute(sql`
    UPDATE project_config_documents
       SET document = jsonb_set(document, ${path}::text[], ${JSON.stringify(value)}::jsonb)
     WHERE project_id = ${projectId}`);

beforeEach(async () => {
  dispatches.mock.calls.length = 0;
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  prodBinding = await fx.declareProduction(
    {
      baseUrl: 'http://coolify.invalid',
      targets: [{ id: 'p', label: 'Prod', resourceUuid: 'prod-uuid' }],
    },
    'none',
  );
  stagingBinding = await seedDeployBinding(projectId, ownerId, {
    baseUrl: 'http://coolify.invalid',
    targets: [{ id: 's', label: 'Staging', resourceUuid: 'staging-uuid' }],
  });
  await set('{environments,staging}', {
    tier: 'staging',
    deploysFrom: 'main',
    deployment: { binding: stagingBinding, trigger: 'on-request' },
  });
  await set('{release,approval,required}', true);
  await fx.seedReleaseRunner();
  const cut = await fx.claim([await fx.insertIssue()]);
  runId = cut.runId;
  await db.execute(sql`
    INSERT INTO release_approvals (project_id, run_id, requested_by_user, evidence_commit, evidence_reading)
    VALUES (${projectId}, ${runId}, ${ownerId}, ${COMMIT}, 'GET /api/health 200')`);
});

const deploy = (body: unknown) =>
  api(token, 'POST', `/api/projects/${projectId}/integrations/coolify/deploy`, body);

describe('a release run awaiting approval deploys by the environment its binding serves', () => {
  it('dispatches a staging deploy under the pending run', async () => {
    const res = await deploy({ pipelineRunId: runId, integrationId: stagingBinding });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect(res.body).toMatchObject({ dispatched: true });
    expect(dispatches.mock.calls.length).toBe(1);
  });

  it('still refuses the production deploy under the same run, naming RELEASE_AWAITING_APPROVAL', async () => {
    const res = await deploy({ pipelineRunId: runId, integrationId: prodBinding });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('RELEASE_AWAITING_APPROVAL');
    expect(dispatches.mock.calls.length).toBe(0);
  });

  it('still refuses a deploy that names no binding where several are active', async () => {
    const res = await deploy({ pipelineRunId: runId });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('RELEASE_AWAITING_APPROVAL');
    expect(dispatches.mock.calls.length).toBe(0);
  });

  it('still refuses a staging binding that shares production’s application', async () => {
    await db.execute(sql`
      UPDATE integration_bindings
         SET config = jsonb_set(config, '{targets,0,resourceUuid}', '"prod-uuid"')
       WHERE id = ${stagingBinding}`);
    const res = await deploy({ pipelineRunId: runId, integrationId: stagingBinding });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('RELEASE_AWAITING_APPROVAL');
    expect(dispatches.mock.calls.length).toBe(0);
  });

  it('refuses a binding no environment names, by name, and sends nothing', async () => {
    const stray = await seedDeployBinding(projectId, ownerId, {
      baseUrl: 'http://coolify.invalid',
      targets: [{ id: 'x', label: 'Stray', resourceUuid: randomUUID() }],
    });
    const res = await deploy({ pipelineRunId: runId, integrationId: stray });
    expect(res.status).toBe(422);
    const text = JSON.stringify(res.body);
    expect(text).toContain('COOLIFY_INTEGRATION_UNRESOLVED');
    expect(text).toContain('no environment of the project document');
    expect(text).not.toContain('RELEASE_AWAITING_APPROVAL');
    expect(dispatches.mock.calls.length).toBe(0);
    await set('{environments,preview}', {
      tier: 'staging',
      deploysFrom: 'main',
      deployment: { binding: stray, trigger: 'on-request' },
    });
    const again = await deploy({ pipelineRunId: runId, integrationId: stray });
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300);
    expect(dispatches.mock.calls.length).toBe(1);
  });
});

describe('ISS-2120: an issue whose builder run is closed deploys by its binding, or is refused by name', () => {
  it('deploys a staging binding with no open run, at the branch head, and never answers a bare no-run', async () => {
    const issueId = await fx.insertIssue();
    const res = await deploy({ issueId, integrationId: stagingBinding });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect(JSON.stringify(res.body)).not.toContain('no-run');
    expect(res.body).toMatchObject({ dispatched: true });
    expect(dispatches.mock.calls.length).toBe(1);
  });

  it('refuses a production binding with no run, naming the run it takes, and sends nothing', async () => {
    const issueId = await fx.insertIssue();
    const res = await deploy({ issueId, integrationId: prodBinding });
    expect(res.status).toBe(422);
    const text = JSON.stringify(res.body);
    expect(text).toContain('RELEASE_RUN_NOT_OPEN');
    expect(text).toContain('pipelineRunId');
    expect(text).not.toContain('no-run');
    expect(dispatches.mock.calls.length).toBe(0);
  });

  it('refuses a call that names no binding where several are active, by name', async () => {
    const issueId = await fx.insertIssue();
    const res = await deploy({ issueId });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('COOLIFY_INTEGRATION_UNRESOLVED');
    expect(dispatches.mock.calls.length).toBe(0);
  });
});
