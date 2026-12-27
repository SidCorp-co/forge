// ISS-2247: a breaker opened with no reason, time or count, and an on-land environment then
// stopped deploying with nobody told.
// @direct-test-of packages/core/src/integrations/deploy/coolify/circuit-breaker.ts
// @direct-test-of packages/core/src/release-batch/landing-deploy.ts
// @direct-test-of packages/core/src/masters/owed.ts

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  maybeResetBreaker,
  maybeTripBreaker,
} from '../../src/integrations/deploy/coolify/circuit-breaker.js';
import { deployLanding } from '../../src/release-batch/landing-deploy.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { seedDeployBinding, seedProjectDocument } from '../helpers/release-world.js';

const FAILURE = 'primary: Coolify answered HTTP 500 to POST /deploy';
const MERGED = '307f35d820bb5cb74a0f53954aaed97df036431a';
let projectId: string;
let owner: string;
let bindingId: string;
let connectionId: string;

const owedLine = async () => {
  const res = await api(owner, 'GET', `/api/projects/${projectId}/masters/owed`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.work as { owedLine: string }).owedLine;
};
const bindingCard = async () => {
  const res = await api(owner, 'GET', `/api/projects/${projectId}/integrations/status`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const cards = res.body.cards as { meta: Record<string, unknown> }[];
  return cards.find((c) => c.meta.bindingId === bindingId)?.meta;
};

beforeAll(async () => {
  const user = await createTestUser({ verified: true });
  projectId = (await createTestProject(user.id)).id;
  await addProjectMember(projectId, user.id, 'admin');
  owner = await userToken(user.id);
  await bindTestRunner(projectId, await createTestDevice(user.id));
  bindingId = await seedDeployBinding(projectId, user.id, {
    targets: [{ id: 'primary', label: 'primary', resourceUuid: 's48k8o8gs0kww8o8swwos88w' }],
  });
  await seedProjectDocument(projectId, user.id, {
    defaultBranch: 'dev',
    environments: {
      dev: { tier: 'dev', deploysFrom: 'dev', deployment: { binding: bindingId, trigger: 'on-land' } },
    },
  });
  const [binding] = await rows<{ connection_id: string }>(
    sql`SELECT connection_id FROM integration_bindings WHERE id = ${bindingId}`,
  );
  connectionId = binding?.connection_id as string;
  for (let i = 0; i < 3; i += 1) {
    await db.execute(sql`
      INSERT INTO integration_deliveries (binding_id, direction, event_name, status, error_message)
      VALUES (${bindingId}, 'outbound', 'release.requested', 'failed', ${FAILURE})`);
  }
}, 120_000);

describe('an open circuit breaker says why, and a stopped on-land deploy is told (ISS-2247)', () => {
  it('owes the master nothing about deploys while the breaker is closed', async () => {
    expect(await owedLine()).not.toContain('stopped deploying');
  });

  it('records the failure, the time, the count and what closes it on the binding status', async () => {
    expect(await maybeTripBreaker({ bindingId, connectionId, failure: FAILURE })).toBe(true);
    expect(await bindingCard()).toMatchObject({
      breakerOpen: true,
      breaker: {
        failure: FAILURE,
        failures: 3,
        openedAt: expect.stringMatching(/^\d{4}-/),
        closes: expect.stringContaining('Test connection'),
      },
    });
  });

  it('names the breaker when a landing is not deployed, and hands the master the fact', async () => {
    const [out] = await deployLanding({ projectId, branch: 'dev', commit: MERGED });
    expect(out?.dispatched).toBe(false);
    expect(out?.why).toContain('circuit breaker');
    expect(out?.why).toContain(FAILURE);
    const line = await owedLine();
    expect(line).toContain('stopped deploying');
    expect(line).toContain('`dev`');
    expect(line).toContain(FAILURE);
  });

  it('drops the record and the fact once the breaker closes', async () => {
    await maybeResetBreaker(connectionId);
    expect((await bindingCard())?.breaker).toBeNull();
    expect(await owedLine()).not.toContain('stopped deploying');
  });
});
