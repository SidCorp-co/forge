// REQ-152 BC-1..7 (ISS-2280 c92-c98): a project's declared app-level reads, listed and run by name on its own service, the infra agent a stub.
// @direct-test-of packages/core/src/servers/declared-reads.ts
// @direct-test-of packages/core/src/servers/declared-read-routes.ts
// @direct-test-of packages/core/src/project-config/service.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const hub = `hub-${tag}`;
const other = `other-${tag}`;
const SECRET = 'sk_live_planted_for_servers_test_72590f';
const READ = {
  name: 'proxy-pool-check',
  server: hub,
  service: hub,
  summary: 'the proxy pool size and the failed queue',
  command: ['php', 'artisan', 'queue:failed'],
  target: 'deployment/hub-api',
};

let projectId = '';
let otherId = '';
let owner = '';
let master = '';
let masterId = '';
let otherMaster = '';
let agent = '';

const reads = (p = projectId) => `/api/projects/${p}/servers/reads`;
const commands = () => `/api/projects/${projectId}/servers/commands`;
const ordered = async () =>
  rows<{ actor_id: string; service_name: string; read_name: string | null; mode: string }>(
    sql`SELECT actor_id, service_name, read_name, mode FROM server_commands WHERE project_id = ${projectId}::uuid AND action = 'exec' ORDER BY created_at`,
  );

async function declare(serviceReads: unknown[], project = projectId) {
  const held = (await api(owner, 'GET', `/api/projects/${project}/config`)).body as {
    revision: number;
    document: Record<string, unknown>;
  };
  return api(owner, 'PUT', `/api/projects/${project}/config`, {
    baseRevision: held.revision,
    document: { ...held.document, serviceReads },
  });
}

/** Stands in for the infra agent: claims each approved exec and reports `result`. */
async function answered<T>(pending: Promise<T>, result: string, exitCode = 0): Promise<T> {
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
        ok: exitCode === 0,
        exitCode,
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
  const otherUser = await createTestUser({ kind: 'agent' });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  otherId = (await createTestProject(ownerUser.id)).id;
  await seedProjectDocument(projectId, ownerUser.id, { environments: {} });
  await seedProjectDocument(otherId, ownerUser.id, { environments: {} });
  await addProjectMember(projectId, masterUser.id, 'member');
  await addProjectMember(projectId, agentUser.id, 'member');
  await addProjectMember(otherId, otherUser.id, 'member');
  masterId = masterUser.id;
  owner = await userToken(ownerUser.id);
  master = await patToken(masterUser.id, [projectId]);
  otherMaster = await patToken(otherUser.id, [otherId]);
  agent = await patToken(agentUser.id, [projectId]);
  for (const [project, name] of [
    [projectId, hub],
    [otherId, other],
  ] as const) {
    const res = await api(owner, 'POST', `/api/projects/${project}/servers`, {
      name,
      approverIds: [ownerUser.id],
      role: 'hub',
      kind: 'k8s',
      mode: 'direct_key',
      environment: 'prod',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}, 120_000);

describe('BC-2: a master lists what its project declared, never an argument value', () => {
  it('an empty list says how to declare one', async () => {
    const res = await api(master, 'GET', reads());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.reads).toEqual([]);
    expect(String(res.body.howToDeclare)).toContain('serviceReads');
  });

  it('a declared read lists its name, service and what it reads, and no word of its argv', async () => {
    const written = await declare([READ]);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    const res = await api(master, 'GET', reads());
    expect(res.body).toEqual({
      reads: [
        { name: READ.name, server: hub, service: hub, summary: READ.summary, approval: 'none' },
      ],
      howToDeclare: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('queue:failed');
  });
});

describe('BC-5: a declared read the exec door never runs is refused when declared', () => {
  it('names why, and nothing is saved', async () => {
    const res = await declare([
      READ,
      { ...READ, name: 'pool-wipe', command: ['php', 'artisan', 'migrate:fresh', '--force'] },
    ]);
    expect(res.status).toBe(422);
    const body = JSON.stringify(res.body);
    expect(body).toContain('SERVICE_READ_REFUSED');
    expect(body).toContain('SERVER_COMMAND_ARGV_DENYLISTED');
    const listed = await api(master, 'GET', reads());
    expect((listed.body.reads as { name: string }[]).map((r) => r.name)).toEqual([READ.name]);
  });
});

describe('BC-1, BC-4, BC-6: the master runs a declared read by name', () => {
  it('runs read-only on the service at once and answers with the output scrubbed of the secret it printed', async () => {
    const out = await answered(
      api(master, 'POST', `${reads()}/${READ.name}`, {}),
      `proxies: 25 live of 25\nSTRIPE_KEY=${SECRET}\nfailed jobs: 3`,
    );
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({
      read: READ.name,
      server: hub,
      service: hub,
      state: 'succeeded',
      exitCode: 0,
      outputLimit: 4000,
      cut: null,
    });
    expect(String(out.body.output)).toContain('proxies: 25 live of 25');
    expect(String(out.body.output)).toContain('failed jobs: 3');
    expect(JSON.stringify(out.body)).not.toContain(SECRET);
  });

  it('is recorded on the service history with who, the service, the read name, time and outcome, scrubbed there too', async () => {
    expect(await ordered()).toEqual([
      { actor_id: masterId, service_name: hub, read_name: READ.name, mode: 'immediate' },
    ]);
    const history = await api(owner, 'GET', `${commands()}?server=${hub}`);
    const [row] = history.body.commands as Body[];
    expect(row).toMatchObject({
      read: READ.name,
      service: hub,
      state: 'succeeded',
      exitCode: 0,
      actor: { id: masterId },
    });
    expect(row?.createdAt).toEqual(expect.any(String));
    expect(row?.finishedAt).toEqual(expect.any(String));
    expect(JSON.stringify(row)).not.toContain(SECRET);
    const stored = await rows<{ result: string }>(
      sql`SELECT result FROM server_commands WHERE project_id = ${projectId}::uuid AND read_name = ${READ.name}`,
    );
    expect(stored[0]?.result).not.toContain(SECRET);
  });

  it('output cut to the limit carries the notice naming what was cut', async () => {
    const notice = '[cut: last 40 of 900 lines shown; rerun the command narrower]';
    const out = await answered(
      api(master, 'POST', `${reads()}/${READ.name}`, {}),
      `${notice}\nline 900 of the output`,
    );
    expect(out.body).toMatchObject({ outputLimit: 4000, cut: notice });
  });
});

describe('BC-3: a read that is not declared is refused by name and nothing runs', () => {
  it('names the read and the declared names', async () => {
    const before = (await ordered()).length;
    const res = await api(master, 'POST', `${reads()}/queue-size`, {});
    expect(res.status).toBe(404);
    const body = JSON.stringify(res.body);
    expect(body).toContain('SERVER_READ_UNDECLARED');
    expect(body).toContain('queue-size');
    expect(body).toContain(READ.name);
    expect((await ordered()).length).toBe(before);
  });
});

describe('BC-7: one project cannot run a declared read on another project service', () => {
  it("another project's master is refused on this project's read door, and nothing runs", async () => {
    const before = (await ordered()).length;
    const res = await api(otherMaster, 'POST', `${reads()}/${READ.name}`, {});
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toMatch(/servers\.command|PROJECT|FENCE|FORBIDDEN/);
    expect((await ordered()).length).toBe(before);
  });

  it("a read declared on another project's service is refused by name when declared", async () => {
    const res = await declare([{ ...READ, name: 'their-pool', server: other, service: other }]);
    expect(res.status).toBe(422);
    const body = JSON.stringify(res.body);
    expect(body).toContain('SERVICE_READ_REFUSED');
    expect(body).toMatch(/SERVER_OF_OTHER_PROJECT|SERVER_SERVICE_OF_OTHER_PROJECT|SERVER_UNKNOWN/);
  });
});
