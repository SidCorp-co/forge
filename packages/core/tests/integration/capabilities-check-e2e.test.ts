/**
 * ISS-1693: a master (and a room agent) that is about to say there is no browser or no live test
 * account asks Forge what the project holds and is told, with the door; the ask is counted per project
 * and day, and the capability index every master prompt carries names the guides and the holdings.
 * Planted with the two cases of 2026-12-08: a Forge Box as the browser, and two test-scope secrets as a
 * live test account. Fake secret values only. Against real Postgres.
 *
 * @direct-test-of packages/core/src/capabilities/check.ts
 * @direct-test-of packages/core/src/capability-ports.ts
 * @direct-test-of packages/core/src/capabilities/holdings.ts
 * @direct-test-of packages/core/src/capabilities/held-asks.ts
 * @direct-test-of packages/core/src/capabilities/routes.ts
 * @direct-test-of packages/core/src/capabilities/for-prompt.ts
 * @direct-test-of packages/core/src/prompt/checkout-orientation.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { agentGuides } from '../../src/capabilities/index.js';
import { servedCheckoutOrientation } from '../../src/prompt/checkout-orientation.js';
import { api, userToken } from '../helpers/api.js';
import { seedDeclaredRunWorld, world } from '../helpers/declared-run-secrets-world.js';
import { createTestUser, rows } from '../helpers/factories.js';
import { healthy } from '../helpers/forge-box-world.js';
import { writeNamedSecret } from '../helpers/named-secret.js';

type Check = {
  kinds: string[];
  read: string;
  held: { kind: string; name: string; door: string }[];
  heldNone: string[];
  counted: boolean;
  say: string;
};

beforeEach(async () => {
  await seedDeclaredRunWorld();
  const token = await userToken(world.ownerId);
  // the second test-scope secret: stored, and named by no testing profile
  const put = await writeNamedSecret(
    token,
    world.projectId,
    'test',
    'growth-stray',
    'stray-account@growth.test:Corr3ct-H0rse-Battery',
  );
  expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
  await rows(sql`UPDATE devices SET box_health = ${JSON.stringify(healthy())}::jsonb,
                 box_health_at = now() WHERE id = ${world.box}::uuid`);
});

const check = async (project: string, body: Record<string, unknown>) =>
  api(await userToken(world.ownerId), 'POST', `/api/projects/${project}/capabilities/check`, body);

describe('the capability check answers what Forge holds, and counts the asks that found it', () => {
  it('names the Forge Box and both test-scope secrets for a master that says it has no browser and no login', async () => {
    const res = await check(world.projectId, {
      want: 'a browser and a live test account to walk the dashboard as a user',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const c = (res.body as { check: Check }).check;
    expect(c.kinds).toEqual(['account', 'browser']);
    const names = c.held.map((h) => h.name);
    // the box is every mode a bound device serves: the healthy device serves browser and android
    expect(names).toEqual([
      'stg/admin',
      'secret://test/growth-stray',
      'forge-box browser',
      'forge-box android',
    ]);
    expect(c.held.find((h) => h.kind === 'browser')?.door).toContain(
      `POST /api/projects/${world.projectId}/boxes`,
    );
    expect(c.held.find((h) => h.name === 'stg/admin')?.door).toContain(
      'testing-profiles/stg/secrets?actor=admin&environment=stg',
    );
    expect(c.counted).toBe(true);
    // no value of a secret leaves the check
    expect(JSON.stringify(res.body)).not.toContain('Corr3ct-H0rse');
  });

  it('reads a key held only as a secret-typed variable as held: names it and its environment, never its value (ISS-2177)', async () => {
    const token = await userToken(world.ownerId);
    const add = await api(token, 'POST', `/api/projects/${world.projectId}/variables`, {
      key: 'CABYCTL_KEY',
      environment: 'stg',
      secret: true,
      protected: false,
      value: 'Corr3ct-V4riable-Value',
    });
    expect(add.status, JSON.stringify(add.body)).toBeLessThan(300);
    const res = await check(world.projectId, { want: 'the mail management API key' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const c = (res.body as { check: Check }).check;
    expect(c.heldNone).toEqual([]);
    expect(c.held.map((h) => h.name)).toEqual(['variable://CABYCTL_KEY@stg']);
    expect(c.held[0]?.door).toContain('/api/jobs/self/variables/stg');
    expect(c.say).not.toContain("owner's to supply");
    expect(JSON.stringify(res.body)).not.toContain('Corr3ct-V4riable');
  });

  it('counts each ask for what was held per project, day and kind, readable, and none for a project holding nothing', async () => {
    await check(world.projectId, { want: 'a browser and a login' });
    await check(world.projectId, { want: 'a browser', kind: 'browser' });
    // another project holds nothing: told so, and nothing counted
    const none = await check(world.otherId, { want: 'a browser' });
    expect((none.body as { check: Check }).check).toMatchObject({
      held: [],
      heldNone: ['browser'],
      counted: false,
    });
    const token = await userToken(world.ownerId);
    const mine = await api(
      token,
      'GET',
      `/api/projects/${world.projectId}/capabilities/held-asks?days=7`,
    );
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const days = (
      mine.body as { days: { day: string; total: number; byKind: Record<string, number> }[] }
    ).days;
    expect(days).toHaveLength(1);
    expect(days[0]?.byKind).toEqual({ account: 1, browser: 2 });
    expect(days[0]?.total).toBe(3);
    const other = await api(token, 'GET', `/api/projects/${world.otherId}/capabilities/held-asks`);
    expect((other.body as { days: unknown[] }).days).toEqual([]);
  });

  it('refuses a body that is not the check by name', async () => {
    const bad = await check(world.projectId, { want: '' });
    expect(bad.status).toBe(400);
    const extra = await check(world.projectId, { want: 'x', surprise: true });
    expect(extra.status).toBe(400);
  });

  // debt 7ec2349a: each route declared its read `resolved` and no handler checked it, so any signed-in user read any project
  it('refuses a signed-in user with no grant on the project at each read door, naming nothing it holds', async () => {
    const stranger = await userToken((await createTestUser({ verified: true })).id);
    const asks = [
      ['POST', `/api/projects/${world.projectId}/capabilities/check`, { want: 'a browser' }],
      ['GET', `/api/projects/${world.projectId}/capabilities/held-asks`, undefined],
      ['GET', `/api/projects/${world.projectId}/boxes`, undefined],
    ] as const;
    for (const [method, path, body] of asks) {
      const res = await api(stranger, method, path, body);
      expect(
        [403, 404],
        `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`,
      ).toContain(res.status);
      expect(JSON.stringify(res.body)).not.toContain('forge-box');
    }
  });
});

describe('a deploy want names the route the project holds (ISS-2095 c18, FB-1365)', () => {
  const declare = async (
    machine: string,
    environment: string,
    service: string,
    project: string,
  ) => {
    const token = await userToken(world.ownerId);
    const made = await api(token, 'POST', `/api/projects/${world.projectId}/servers`, {
      name: machine,
      approverIds: [world.ownerId],
      role: 'api',
      kind: 'k8s',
      mode: 'in_cluster',
      environment,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const added = await api(token, 'POST', `/api/projects/${project}/servers/${machine}/services`, {
      name: service,
      projectId: project,
    });
    return added;
  };

  it('names its own service and cluster, the ordering door and the wait, and no other project’s service', async () => {
    const added = await declare('rke2-probe', 'prod', 'stg-hub-frontend', world.projectId);
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    await rows(sql`INSERT INTO server_services (server_id, project_id, name)
      SELECT id, ${world.otherId}::uuid, 'other-api' FROM servers WHERE name = 'rke2-probe'`);
    const res = await check(world.projectId, { want: 'a staging deploy' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const c = (res.body as { check: Check }).check;
    const route = c.held.find((h) => h.name === 'service://rke2-probe/stg-hub-frontend');
    expect(route?.door).toContain(`POST /api/projects/${world.projectId}/servers/commands`);
    expect(c.say).toContain('restart waits for an approval');
    expect(JSON.stringify(res.body)).not.toContain('other-api');
  });

  it('says no deploy route is held where there is none, never only the environment addresses', async () => {
    const res = await check(world.projectId, { want: 'a staging deploy' });
    const c = (res.body as { check: Check }).check;
    expect(c.say).toContain('Forge holds no deploy route for this project');
    expect(c.counted).toBe(false);
  });
});

describe('every master prompt carries the capability index', () => {
  it('names each agent guide, the project’s holdings and the check, in the served orientation', async () => {
    const text = await servedCheckoutOrientation(world.projectId, 'adminhub');
    expect(text).toContain('## What Forge gives you (index)');
    for (const g of agentGuides()) expect(text).toContain(`- ${g.slug}`);
    expect(text).toContain(`projects/${world.projectId}/capabilities/check`);
    expect(text).toContain('admin (project-admin)');
    expect(text).toContain('growth-stray');
    expect(text).toContain('browser on 1 device');
    expect(text).toContain('stg (staging)');
    expect(text).not.toContain('https://stg.adminhub.example.test');
    expect(text).not.toContain('Corr3ct-H0rse');
  });
});
