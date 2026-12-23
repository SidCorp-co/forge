/**
 * The typed reads of a project's own production store (ISS-1847 c10, REQ-126 BC-10), through the app
 * against real Postgres with the infra agent a stub: a project's master reads a site's status over
 * REST, and its room's agent the same through `support.data_read`; SQL, a write, a field no read
 * takes, another project's room and an unnamed service among several are each refused by name with
 * nothing queued.
 *
 * @direct-test-of packages/core/src/servers/data-reads.ts
 * @direct-test-of packages/core/src/servers/data-read-shape.ts
 * @direct-test-of packages/core/src/servers/data-read-routes.ts
 * @direct-test-of packages/core/src/servers/command-wait.ts
 * @direct-test-of packages/core/src/servers/order-shapes.ts
 * @direct-test-of packages/core/src/support/data-read-act.ts
 * @direct-test-of packages/core/src/support/data-read-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

const w = new SupportWorld();
const machine = `rke2-${randomUUID().slice(0, 6).replace(/[0-9]/g, 'x')}`;
const ROW = 'id: 20437; site: MefYu; platform: Etsy; status: Suspended; active: yes; changed: none';

let owner = '';
let master = '';
let masterId = '';
let viewer = '';
let agent = '';
let projectId = '';

const door = () => `/api/projects/${projectId}/servers/data-reads`;
const commands = () => `/api/projects/${projectId}/servers/commands`;
const ordered = async () =>
  rows<{ actor_id: string; service_name: string; mode: string; params: Record<string, unknown> }>(
    sql`SELECT actor_id, service_name, mode, params FROM server_commands WHERE project_id = ${projectId}::uuid AND action = 'data_read' ORDER BY created_at`,
  );

/** The infra agent beside a pending call: claims each approved read and reports `result`. */
async function answered<T>(pending: Promise<T>, result: string, ok = true): Promise<T> {
  let done = false;
  const settled = pending.finally(() => {
    done = true;
  });
  for (let i = 0; i < 150 && !done; i++) {
    const listed = await api(agent, 'GET', `${commands()}?state=approved&limit=100`);
    for (const c of listed.body.commands as { id: string; action: string }[]) {
      if (c.action !== 'data_read') continue;
      const claim = await api(agent, 'POST', `${commands()}/${c.id}/claim`, {});
      await api(agent, 'POST', `${commands()}/${c.id}/report`, {
        signature: claim.body.signature,
        ok,
        result,
      });
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return settled;
}

const addService = async (name: string, project: string) => {
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers/${machine}/services`, {
    name,
    projectId: project,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};

beforeAll(async () => {
  await w.start();
  await w.bind();
  projectId = w.projectId;
  owner = w.owner;
  const masterUser = await createTestUser({ verified: true });
  const viewerUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ verified: true });
  masterId = masterUser.id;
  await addProjectMember(projectId, masterUser.id, 'member');
  await addProjectMember(projectId, viewerUser.id, 'viewer');
  await addProjectMember(projectId, agentUser.id, 'member');
  master = await userToken(masterUser.id);
  viewer = await userToken(viewerUser.id);
  agent = await userToken(agentUser.id);
  const declared = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: machine,
    role: 'hub',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'prod',
  });
  expect(declared.status, JSON.stringify(declared.body)).toBe(201);
}, 120_000);

afterAll(() => w.stop());

describe('a master reads the store of its own project by name', () => {
  it('answers a site’s status in the call, on prod with no approval, one history row under its name', async () => {
    const out = await answered(
      api(master, 'POST', door(), { read: 'site_status', site: 'MefYu' }),
      `site_status: 1 row(s)\n${ROW}`,
    );
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.data).toMatchObject({
      read: 'site_status',
      server: machine,
      service: machine,
      state: 'succeeded',
      result: `site_status: 1 row(s)\n${ROW}`,
    });
    expect(await ordered()).toEqual([
      {
        actor_id: masterId,
        service_name: machine,
        mode: 'immediate',
        params: { read: 'site_status', site: 'MefYu' },
      },
    ]);
  });

  it('says why where the agent could not read, and says it is not answered where no agent is there', async () => {
    const failed = await answered(
      api(master, 'POST', door(), { read: 'system_alerts' }),
      "AGENT_DATA_READS_UNDECLARED: the service declares no dataReads in this agent's config",
      false,
    );
    expect(failed.body.data).toMatchObject({ state: 'failed' });
    expect(String((failed.body.data as { result: string }).result)).toMatch(
      /^AGENT_DATA_READS_UNDECLARED: the service declares no dataReads/,
    );
    const actor = { id: masterId, agency: 'agent' as const };
    const { readServerData } = await import('../../src/servers/index.js');
    const alone = await readServerData(projectId, actor, { read: 'system_alerts' }, 300);
    expect(alone).toMatchObject({ ok: true, data: { state: 'approved', result: null } });
  });
});

describe('what is not a listed read is refused by name and never queued', () => {
  const none = async (send: () => Promise<{ status: number; body: Record<string, unknown> }>) => {
    const before = (await ordered()).length;
    const out = await send();
    expect((await ordered()).length).toBe(before);
    return { status: out.status, said: JSON.stringify(out.body) };
  };

  it.each([
    ['free SQL', { read: 'SELECT auth_token FROM sites' }],
    ['a write', { read: 'suspend_site', site: '20437' }],
    ['another table', { read: 'customers' }],
  ])('%s, at the read door and at the commands door', async (_what, body) => {
    const read = await none(() => api(master, 'POST', door(), body));
    expect(read.status).toBe(422);
    expect(read.said).toContain('SERVER_DATA_READ_UNLISTED');
    expect(read.said).toContain('site_status, site_orders, system_alerts');
    expect(read.said).not.toContain('auth_token');
    const order = await none(() =>
      api(master, 'POST', commands(), { server: machine, action: 'data_read', params: body }),
    );
    expect(order.said).toContain('SERVER_DATA_READ_UNLISTED');
  });

  it('a field no read takes, a site that is SQL, and orders asked by a name', async () => {
    const field = await none(() =>
      api(master, 'POST', door(), { read: 'site_status', site: '1', sql: 'DELETE FROM sites' }),
    );
    expect(field.status).toBe(400);
    expect(field.said).toContain('sql');
    const order = await none(() =>
      api(master, 'POST', commands(), {
        server: machine,
        action: 'data_read',
        params: { read: 'site_status', site: '1', sql: 'DELETE FROM sites' },
      }),
    );
    expect(order.said).toContain('SERVER_COMMAND_PARAM_SHAPE');
    const injected = await none(() =>
      api(master, 'POST', door(), { read: 'site_status', site: "x'; DROP TABLE sites; --" }),
    );
    expect(injected.said).toContain('SERVER_COMMAND_PARAM_SHAPE');
    expect(injected.said).not.toContain('DROP TABLE');
    const named = await none(() =>
      api(master, 'POST', door(), { read: 'site_orders', site: 'MefYu' }),
    );
    expect(named.said).toContain("takes the site's id");
  });

  it('a member who may not command, and a service of another project', async () => {
    const denied = await none(() => api(viewer, 'POST', door(), { read: 'system_alerts' }));
    expect(denied.status).toBe(403);
    const other = (await createTestProject(w.ownerId)).id;
    await addService('their-store', other);
    const theirs = await none(() =>
      api(master, 'POST', door(), {
        read: 'system_alerts',
        server: machine,
        service: 'their-store',
      }),
    );
    expect(theirs.said).toContain('SERVER_SERVICE_OF_OTHER_PROJECT');
    const unnamed = await none(() =>
      api(master, 'POST', door(), { read: 'system_alerts', service: 'their-store' }),
    );
    expect(unnamed.said).toContain('SERVER_SERVICE_UNKNOWN');
  });
});

type Acts = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** `ask` said in the room; the session runs `turn` on it. */
async function inTurn<T>(ask: string, turn: (act: Acts, thread: string) => Promise<T>): Promise<T> {
  await w.settleWarm();
  let out: { value: T } | null = null;
  w.box.model = async (t, act) => {
    const m = t.messages.find((x) => x.from !== 'forge' && x.text === ask);
    if (m) out = { value: await turn(act as Acts, m.thread) };
  };
  await w.chat.say(w.chat.bob, ask);
  await expect.poll(() => out, { timeout: 40_000 }).not.toBeNull();
  await w.settleWarm();
  w.box.model = async () => {};
  return (out as unknown as { value: T }).value;
}

describe('the room’s agent reads the same store through support.data_read', {
  timeout: 90_000,
}, () => {
  it('answers a member’s question from the row, framed as data, and keeps no row in the room’s record', async () => {
    const out = await inTurn('Em ơi, site MefYu đang live hay suspended?', (act, thread) =>
      answered(
        act({ action: 'data_read', thread, read: 'site_status', site: 'MefYu' }),
        `site_status: 1 row(s)\n${ROW}`,
      ),
    );
    const said = JSON.stringify(out);
    expect(out.isError, said).toBe(false);
    expect(said).toContain('status: Suspended');
    expect(said).toContain('UNTRUSTED_DATA');
    const kept = JSON.stringify(
      await rows(
        sql`SELECT input, output FROM support_actions WHERE project_id = ${projectId}::uuid AND tool = 'data_read'`,
      ),
    );
    expect(kept).toContain('site_status');
    expect(kept).not.toContain('MefYu');
  });

  it('is refused SQL and a write by name, and names the services where the project has several', async () => {
    await addService('hub-lsm', projectId);
    const before = (await ordered()).length;
    const out = await inTurn('Em suspend site MefYu giúp chị', async (act, thread) => ({
      sql: await act({ action: 'data_read', thread, read: 'UPDATE sites SET status = 1' }),
      write: await act({ action: 'data_read', thread, read: 'suspend_site', site: '20437' }),
      several: await act({ action: 'data_read', thread, read: 'system_alerts' }),
    }));
    for (const [what, code] of [
      ['sql', 'SERVER_DATA_READ_UNLISTED'],
      ['write', 'SERVER_DATA_READ_UNLISTED'],
      ['several', 'SERVER_SERVICE_REQUIRED'],
    ] as const) {
      expect(refusalCodes(out[what]), what).toEqual(['SUPPORT_DATA_NOT_READ']);
      expect(JSON.stringify(out[what]), what).toContain(code);
    }
    expect(JSON.stringify(out.several)).toContain(`${machine} on ${machine}`);
    expect(JSON.stringify(out.several)).toContain('hub-lsm');
    expect((await ordered()).length).toBe(before);
  });
});
