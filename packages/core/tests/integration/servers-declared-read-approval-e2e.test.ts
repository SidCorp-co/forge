// REQ-152 c92 (master decision d5dcdef3): a declared read off the read-only form may be declared, and where the
// project's tier policy holds that command it runs only once the machine's approvers approve that declaration; a
// change to it asks again. ISS-2418 c1 (master decision of 2027-01-01): under the starting policy it waits for no one.
// @direct-test-of packages/core/src/servers/declared-reads.ts
// @direct-test-of packages/core/src/servers/declared-read-routes.ts
// @direct-test-of packages/core/src/servers/declared-read-approval.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const hub = `hub-${tag}`;
const READ = {
  name: 'proxy-pool-check',
  server: hub,
  service: hub,
  summary: 'the proxy pool size and how many proxies fail',
  command: ['php', 'artisan', 'proxy-pool:check'],
  target: 'deployment/hub-api',
};

let projectId = '';
let owner = '';
let ownerName = '';
let master = '';
let agent = '';

const reads = () => `/api/projects/${projectId}/servers/reads`;
const commands = () => `/api/projects/${projectId}/servers/commands`;
const execs = async () =>
  rows<{ id: string; state: string; mode: string; read_name: string | null }>(
    sql`SELECT id, state, mode, read_name FROM server_commands WHERE project_id = ${projectId}::uuid AND action = 'exec' ORDER BY created_at`,
  );
const approvalOf = async () =>
  ((await api(master, 'GET', reads())).body.reads as { name: string; approval: string }[]).find(
    (r) => r.name === READ.name,
  )?.approval;

async function declare(serviceReads: unknown[]) {
  const held = (await api(owner, 'GET', `/api/projects/${projectId}/config`)).body as {
    revision: number;
    document: Record<string, unknown>;
  };
  return api(owner, 'PUT', `/api/projects/${projectId}/config`, {
    baseRevision: held.revision,
    document: { ...held.document, serviceReads },
  });
}

async function answered<T>(pending: Promise<T>, result: string): Promise<T> {
  let done = false;
  const settled = pending.finally(() => {
    done = true;
  });
  for (let i = 0; i < 150 && !done; i++) {
    const listed = await api(agent, 'GET', `${commands()}?state=approved&limit=100`);
    for (const c of listed.body.commands as { id: string; action: string }[]) {
      if (c.action !== 'exec') continue;
      const claim = await api(agent, 'POST', `${commands()}/${c.id}/claim`, {});
      await api(agent, 'POST', `${commands()}/${c.id}/report`, {
        signature: claim.body.signature,
        ok: true,
        exitCode: 0,
        result,
      });
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return settled;
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const masterUser = await createTestUser({ kind: 'agent' });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  await seedProjectDocument(projectId, ownerUser.id, { environments: {} });
  await addProjectMember(projectId, masterUser.id, 'member');
  await addProjectMember(projectId, agentUser.id, 'member');
  owner = await userToken(ownerUser.id);
  master = await patToken(masterUser.id, [projectId]);
  agent = await patToken(agentUser.id, [projectId]);
  const [named] = await rows<{ name: string }>(
    sql`SELECT coalesce(display_name, email) AS name FROM users WHERE id = ${ownerUser.id}::uuid`,
  );
  ownerName = named?.name ?? '';
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: hub,
    approverIds: [ownerUser.id],
    role: 'hub',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'prod',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}, 120_000);

describe('ISS-2418 c1: under the starting policy a declared read off the read-only form waits for no one', () => {
  it('is listed as needing no approval, and asking for one is refused by name', async () => {
    const written = await declare([READ]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(await approvalOf()).toBe('none');
    const asked = await api(master, 'POST', `${reads()}/${READ.name}/approval`, {});
    expect(asked.status).toBe(409);
    expect(JSON.stringify(asked.body)).toContain('SERVER_READ_NEEDS_NO_APPROVAL');
    expect(await execs()).toEqual([]);
  });
});

describe('where the policy holds a production write, a declared read off the read-only form runs only after its declaration is approved', () => {
  beforeAll(async () => {
    const held = await setTierPolicy(owner, projectId, {
      allows: { production: { write: 'approval' } },
    });
    expect(held.status, JSON.stringify(held.body)).toBeLessThan(300);
  });

  it('is declared, and listed as needing an approval', async () => {
    const written = await declare([READ]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect(await approvalOf()).toBe('needed');
  });

  it('a run before approval is refused by name, naming who approves, and nothing is ordered', async () => {
    const res = await api(master, 'POST', `${reads()}/${READ.name}`, {});
    expect(res.status).toBe(409);
    const body = JSON.stringify(res.body);
    expect(body).toContain('SERVER_READ_NOT_APPROVED');
    expect(body).toContain(ownerName);
    expect(body).toContain(`${READ.name}/approval`);
    expect(await execs()).toEqual([]);
  });

  it('asking once orders one exec waiting for the approvers; asking again answers the same one', async () => {
    const asked = await api(master, 'POST', `${reads()}/${READ.name}/approval`, {});
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect(asked.body).toMatchObject({
      read: READ.name,
      state: 'waiting_approval',
      approvers: [ownerName],
    });
    const again = await api(master, 'POST', `${reads()}/${READ.name}/approval`, {});
    expect(again.status).toBe(200);
    expect(again.body.commandId).toBe(asked.body.commandId);
    expect(await execs()).toEqual([
      {
        id: asked.body.commandId,
        state: 'waiting_approval',
        mode: 'approved',
        read_name: READ.name,
      },
    ]);
    expect(await approvalOf()).toBe('waiting');
    const run = await api(master, 'POST', `${reads()}/${READ.name}`, {});
    expect(run.status).toBe(409);
    expect(JSON.stringify(run.body)).toContain(String(asked.body.commandId));
  });

  it('once the approver approves, the declaration runs at once on every later run', async () => {
    const [waiting] = await execs();
    const approved = await answered(
      api(owner, 'POST', `${commands()}/${waiting?.id}/approve`, {}),
      'pool: 25 live',
    );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await approvalOf()).toBe('approved');
    const out = await answered(api(master, 'POST', `${reads()}/${READ.name}`, {}), 'pool: 24 live');
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ state: 'succeeded' });
    expect(String(out.body.output)).toContain('pool: 24 live');
  });

  it('a changed declaration needs approval again', async () => {
    const changed = { ...READ, command: ['php', 'artisan', 'proxy-pool:check', '--all'] };
    expect((await declare([changed])).status).toBe(200);
    expect(await approvalOf()).toBe('needed');
    const before = (await execs()).length;
    const res = await api(master, 'POST', `${reads()}/${READ.name}`, {});
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('SERVER_READ_NOT_APPROVED');
    expect((await execs()).length).toBe(before);
  });

  it('a read on the read-only form needs no approval, and asking for one is refused by name', async () => {
    const plain = { ...READ, name: 'failed-jobs', command: ['php', 'artisan', 'queue:failed'] };
    expect((await declare([plain])).status).toBe(200);
    const res = await api(master, 'POST', `${reads()}/failed-jobs/approval`, {});
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('SERVER_READ_NEEDS_NO_APPROVAL');
  });
});
