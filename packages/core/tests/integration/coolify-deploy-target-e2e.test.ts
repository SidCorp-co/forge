/**
 * ISS-2427 c7 (REQ-168 BC-7): a deploy names the one binding target it deploys, against a stand-in Coolify.
 * @direct-test-of packages/core/src/integration-door/coolify-routes.ts
 * @direct-test-of packages/core/src/release-batch/coolify-commands.ts
 * @direct-test-of packages/core/src/release-batch/release-coolify.ts
 * @direct-test-of packages/core/src/release-batch/narrowed-binding.ts
 */

import type { Server } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboundDispatchJob } from '../../src/integrations/queue.js';
import { api, userToken } from '../helpers/api.js';
import { deployed, startCoolifyStandIn } from '../helpers/coolify-resource-stand-in.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import {
  registerAllIntegrations,
  seedDeployBinding,
  seedProjectDocument,
} from '../helpers/release-world.js';

const COMMIT = 'c7a1'.padEnd(40, '0');

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/flexcore',
    branchHead: async () => COMMIT,
  }),
}));

const PROD_APP = 'prodapp0000000000000000a';
let server: Server | null = null;
let projectId = '';
let token = '';
let plain = '';
let mixed = '';
let production = '';

const targets = (primary: string, staging: string) => [
  { id: 'p', label: 'primary', resourceUuid: primary },
  { id: 's', label: 'staging', resourceUuid: staging },
];

beforeAll(async () => {
  testEnv();
  const standIn = await startCoolifyStandIn();
  server = standIn.server;
  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();
  const { boss } = await import('../../src/queue/boss.js');
  const { INTEGRATIONS_QUEUE_NAME } = await import('../../src/queue/names.js');
  await boss.createQueue(INTEGRATIONS_QUEUE_NAME);

  const owner = await createTestUser({ verified: true });
  token = await userToken(owner.id);
  projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(projectId, owner.id, 'admin');
  const bind = (primary: string, staging: string) =>
    seedDeployBinding(projectId, owner.id, {
      baseUrl: standIn.url,
      targets: targets(primary, staging),
    });
  plain = await bind('devapp00000000000000000a', 'devstg00000000000000000a');
  mixed = await bind(PROD_APP, 'stgapp00000000000000000a');
  production = await bind(PROD_APP, 'prodstg0000000000000000a');
  const on = (binding: string) => ({ binding, trigger: 'on-request' as const });
  await seedProjectDocument(projectId, owner.id, {
    environments: {
      live: { tier: 'production', deploysFrom: 'main', deployment: on(production) },
      stage: { tier: 'staging', deploysFrom: 'main', deployment: on(mixed) },
      dev: { tier: 'dev', deploysFrom: 'main', deployment: on(plain) },
    },
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
});

beforeEach(async () => {
  await rows(sql`DELETE FROM pgboss_v12.job WHERE name = 'forge.integrations'`);
  await rows(sql`DELETE FROM integration_deliveries WHERE event_name = 'release.requested'`);
  deployed.length = 0;
});

const deploy = async (body: Doc) => {
  const res = await api(
    token,
    'POST',
    `/api/projects/${projectId}/integrations/coolify/deploy`,
    body,
  );
  return { status: res.status, body: res.body as Doc };
};
const queued = () =>
  rows<{ data: OutboundDispatchJob }>(sql`
    SELECT data FROM pgboss_v12.job WHERE name = 'forge.integrations' ORDER BY created_on`);
const sendQueued = async () => {
  const { runOutboundDispatch } = await import('../../src/integrations/queue.js');
  for (const job of await queued()) await runOutboundDispatch(job.data);
};
const refusal = (res: { body: Doc }) => res.body.error?.refusals?.[0] ?? {};

describe('a deploy names the binding target it deploys (ISS-2427 c7)', () => {
  it('deploys the named target alone', async () => {
    const res = await deploy({ integrationId: plain, target: 'staging' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ dispatched: true, integrationIds: [plain] });
    const [job, ...more] = await queued();
    expect(more).toEqual([]);
    expect(job?.data.payload).toMatchObject({ targetLabels: ['staging'] });
    await sendQueued();
    expect(deployed).toEqual(['devstg00000000000000000a']);
  });

  it('deploys every target when none is named, as before', async () => {
    const res = await deploy({ integrationId: plain });
    expect(res.body).toMatchObject({ dispatched: true });
    const [job] = await queued();
    expect(job?.data.payload).not.toHaveProperty('targetLabels');
    await sendQueued();
    expect(deployed).toEqual(['devapp00000000000000000a', 'devstg00000000000000000a']);
  });

  it('refuses a target the binding does not hold, naming the ones it holds, and sends nothing', async () => {
    const res = await deploy({ integrationId: plain, target: 'canary' });
    expect(res.status).toBe(422);
    expect(refusal(res)).toMatchObject({ code: 'COOLIFY_TARGET_UNRESOLVED', path: '/target' });
    expect(refusal(res).detail).toContain('holds "primary", "staging"');
    expect(await queued()).toEqual([]);
  });

  it('refuses a target beside a release run or the fast lane’s targets, by name', async () => {
    const withRun = await deploy({ pipelineRunId: crypto.randomUUID(), target: 'staging' });
    const withLane = await deploy({ integrationId: plain, target: 'staging', targets: ['web'] });
    for (const res of [withRun, withLane]) {
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(
        'a release run (pipelineRunId) deploys every target',
      );
    }
    expect(await queued()).toEqual([]);
  });

  it('asks which binding where several hold targets and none is named', async () => {
    const res = await deploy({ target: 'staging' });
    expect(res.status).toBe(422);
    expect(refusal(res).code).toBe('COOLIFY_INTEGRATION_UNRESOLVED');
    expect(await queued()).toEqual([]);
  });
});

describe('a named target and production’s hold', () => {
  it('holds the whole binding where one of its targets is production’s application', async () => {
    const res = await deploy({ integrationId: mixed });
    expect(res.body).toMatchObject({ dispatched: false });
    expect(await queued()).toEqual([]);
  });

  it('sends staging alone while production stays held', async () => {
    const res = await deploy({ integrationId: mixed, target: 'staging' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ dispatched: true, pendingHumanConfirm: false });
    await sendQueued();
    expect(deployed).toEqual(['stgapp00000000000000000a']);
  });

  it('keeps production’s application held when it is the target named', async () => {
    const res = await deploy({ integrationId: mixed, target: 'primary' });
    expect(res.body).toMatchObject({ dispatched: false });
    expect(await queued()).toEqual([]);
  });

  it('keeps a production site’s own binding held whichever target is named', async () => {
    const res = await deploy({ integrationId: production, target: 'staging' });
    expect(res.body).toMatchObject({ dispatched: false });
    expect(await queued()).toEqual([]);
  });
});
