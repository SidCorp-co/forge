// ISS-2247: an open breaker stopped on-land deploys with no reason kept and nobody told.
// @direct-test-of packages/core/src/integrations/deploy/coolify/circuit-breaker.ts
// @direct-test-of packages/core/src/release-batch/landing-deploy.ts
// @direct-test-of packages/core/src/masters/owed.ts
// @direct-test-of packages/core/src/integrations/health-sweep.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  maybeResetBreaker,
  maybeTripBreaker,
} from '../../src/integrations/deploy/coolify/circuit-breaker.js';
import { runIntegrationsHealthSweep, updateConnection } from '../../src/integrations/index.js';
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

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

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
      dev: {
        tier: 'dev',
        deploysFrom: 'dev',
        deployment: { binding: bindingId, trigger: 'on-land' },
      },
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
    await maybeResetBreaker(connectionId, 'a health check reached every target');
    expect((await bindingCard())?.breaker).toBeNull();
    expect(await owedLine()).not.toContain('stopped deploying');
  });
});

describe('an open breaker closes by itself once Coolify answers again (ISS-2280)', () => {
  let coolifyAnswers = false;
  const probed: string[] = [];
  beforeAll(async () => {
    await updateConnection(connectionId, {
      config: { baseUrl: 'https://coolify.example.com' },
      secrets: { apiToken: 'probe-token' },
    });
    vi.stubGlobal('fetch', async (url: string) => {
      probed.push(url);
      return coolifyAnswers
        ? Response.json([{ uuid: 's48k8o8gs0kww8o8swwos88w', name: 'hub-api' }])
        : new Response('boom', { status: 500 });
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  const trip = async (openedMinutesAgo: number) => {
    await updateConnection(connectionId, { active: true });
    for (let i = 0; i < 3; i += 1) {
      await db.execute(sql`
        INSERT INTO integration_deliveries (binding_id, direction, event_name, status, error_message)
        VALUES (${bindingId}, 'outbound', 'release.requested', 'failed', ${FAILURE})`);
    }
    expect(await maybeTripBreaker({ bindingId, connectionId, failure: FAILURE })).toBe(true);
    await db.execute(sql`
      UPDATE integration_connections
         SET breaker_opened_at = now() - make_interval(mins => ${openedMinutesAgo}::int),
             last_health_at = NULL
       WHERE id = ${connectionId}`);
    probed.length = 0;
  };
  const sweep = async () => {
    await runIntegrationsHealthSweep();
    return bindingCard();
  };

  it('is left alone inside the cooldown', async () => {
    coolifyAnswers = true;
    await trip(1);
    expect(await sweep()).toMatchObject({ breakerOpen: true });
    expect(probed).toEqual([]);
  });

  it('stays open, and keeps why, while the probe fails', async () => {
    coolifyAnswers = false;
    await trip(30);
    expect(await sweep()).toMatchObject({ breakerOpen: true, breaker: { failure: FAILURE } });
    expect(probed.length).toBeGreaterThan(0);
  });

  it('closes on a probe Coolify answers, recording what closed it and what had opened it', async () => {
    coolifyAnswers = true;
    await trip(30);
    expect(await sweep()).toMatchObject({
      breakerOpen: false,
      breaker: null,
      breakerClosed: {
        failure: FAILURE,
        closedAt: expect.stringMatching(/^\d{4}-/),
        closedWhy: expect.stringContaining('health check'),
      },
    });
  });

  it('never re-enables a connection a person turned off after it tripped', async () => {
    coolifyAnswers = true;
    await trip(30);
    await updateConnection(connectionId, { active: false });
    await runIntegrationsHealthSweep();
    expect(probed).toEqual([]);
    const [row] = await rows<{ active: boolean }>(
      sql`SELECT active FROM integration_connections WHERE id = ${connectionId}`,
    );
    expect(row?.active).toBe(false);
  });
});
