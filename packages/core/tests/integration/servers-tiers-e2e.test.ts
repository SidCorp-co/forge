/**
 * What an order on a server does under the project's tier policy (ISS-2034, ISS-2035, REQ-141): the
 * org's starting policy reproduces what servers did (dev and stg run at once, prod waits), a project
 * that sets its own policy moves the line, and `refuse` stops the act by name with the machine, its
 * tier, the act and who may grant it.
 *
 * @direct-test-of packages/core/src/project-config/tiers.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/core/src/servers/grants.ts
 * @direct-test-of packages/core/src/servers/read.ts
 */

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let owner: string;
let ownerUserId: string;
let member: string;

async function declare(server: string, environment: string) {
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: server,
    approverIds: [ownerUserId],
    role: 'api',
    kind: 'k8s',
    mode: 'direct_key',
    environment,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

/** A machine's own service declares no environment until someone names one. */
async function declareServiceEnvironment(server: string, environment: string) {
  const services = `/api/projects/${projectId}/servers/${server}/services`;
  await api(owner, 'DELETE', `${services}/${server}`);
  const res = await api(owner, 'POST', services, { name: server, projectId, environment });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

const order = (server: string, action: string) =>
  api(member, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    action,
    params: { target: 'deployment/api' },
  });

const setTiers = (policy: Record<string, unknown>) => setTierPolicy(owner, projectId, policy);

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  ownerUserId = ownerUser.id;
  member = await userToken(memberUser.id);
  await declare(name('dev'), 'dev');
  await declare(name('stg'), 'stg');
  await declare(name('prod'), 'prod');
  await declareServiceEnvironment(name('stg'), 'stg');
}, 120_000);

describe("the org's starting policy: each machine reads its environment's tier", () => {
  it('shows the tier on each machine and orders as before: dev and stg at once, prod waits', async () => {
    const listed = (await api(member, 'GET', `/api/projects/${projectId}/servers`)).body
      .servers as { name: string; tier: string }[];
    const tierOf = (n: string) => listed.find((s) => s.name === name(n))?.tier;
    expect([tierOf('dev'), tierOf('stg'), tierOf('prod')]).toEqual([
      'development',
      'staging',
      'production',
    ]);
    expect((await order(name('dev'), 'restart')).body.command).toMatchObject({ state: 'approved' });
    expect((await order(name('stg'), 'restart')).body.command).toMatchObject({ state: 'approved' });
    expect((await order(name('prod'), 'restart')).body.command).toMatchObject({
      state: 'waiting_approval',
    });
  });
});

describe("a project's own tier policy moves the line", () => {
  it('holds the boundary core keeps: production never allows a write alone', async () => {
    const past = await setTiers({ allows: { production: { write: 'allow' } } });
    expect(past.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(past.body)).toContain('TIER_ALLOW_EXCEEDS_BOUNDARY');
  });

  it('makes a staging write wait where the project says approval, and the view says so', async () => {
    const set = await setTiers({ allows: { staging: { write: 'approval' } } });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    expect((await order(name('stg'), 'restart')).body.command).toMatchObject({
      state: 'waiting_approval',
    });
    const listed = (await api(member, 'GET', `/api/projects/${projectId}/servers`)).body
      .servers as { name: string; actions: { action: string; needsApproval: boolean }[] }[];
    const stg = listed.find((s) => s.name === name('stg'));
    expect(stg?.actions.find((a) => a.action === 'restart')?.needsApproval).toBe(true);
  });

  it('refuses by name where the project says refuse: machine, tier, act and who may grant', async () => {
    const set = await setTiers({ allows: { production: { write: 'refuse' } } });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    const res = await order(name('prod'), 'restart');
    expect(res.status).toBe(403);
    const text = JSON.stringify(res.body);
    expect(text).toContain('TIER_ACT_EXCEEDS');
    expect(text).toContain(name('prod'));
    expect(text).toContain('production tier');
    expect(text).toContain('`write`');
    expect(text).toContain('servers.approve');
    // a read on the same machine is another act and still runs
    expect((await order(name('prod'), 'logs')).body.command).toMatchObject({ state: 'approved' });
  });

  it('reads a declared machine as the tier the project names', async () => {
    const set = await setTiers({ declared: { [`server:${name('prod')}`]: 'sandbox' } });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    expect((await order(name('prod'), 'restart')).body.command).toMatchObject({
      state: 'approved',
    });
  });
});
