// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/exec-argv.ts
// @direct-test-of packages/core/src/servers/exec-denylist.ts
// @direct-test-of packages/core/src/servers/session-lines.ts
// ISS-2338: each planted exec argv takes its own path through the ledger, read back afterwards.

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const prod = `prod-k8s-${tag}`;
const dev = `dev-k8s-${tag}`;
const coolify = `prod-coolify-${tag}`;
let projectId: string;
let owner: string;
let ownerId: string;
let agent: string;
let agentId: string;

type View = {
  id: string;
  state: string;
  mode: string;
  params: { command?: unknown };
  actor: { id: string | null; agency: string | null };
  approver: { id: string } | null;
  after: Record<string, unknown> | null;
  result: string | null;
  exitCode: number | null;
};

const base = () => `/api/projects/${projectId}/servers/commands`;
const exec = (command: string[]) =>
  api(agent, 'POST', base(), {
    server: prod,
    action: 'exec',
    params: { target: 'deployment/api', command },
  });
const count = async () =>
  Number(
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM server_commands WHERE project_id = ${projectId} AND action = 'exec'`,
      )
    )[0]?.n,
  );
const history = async (id: string) => {
  const res = await api(owner, 'GET', `${base()}?server=${prod}`);
  return (res.body.commands as View[]).find((c) => c.id === id);
};

async function run(id: string, ok: boolean, exitCode: number, result: string) {
  const claim = await api(agent, 'POST', `${base()}/${id}/claim`, {});
  expect(claim.status, JSON.stringify(claim.body)).toBe(200);
  const done = await api(agent, 'POST', `${base()}/${id}/report`, {
    signature: claim.body.signature,
    ok,
    after: { exitCode, timedOut: false },
    result,
  });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  // ISS-2418: a write waits only where the project's own tier policy holds it, as this one does
  const held = { write: 'approval' };
  await seedTierPolicy(projectId, {
    allows: { development: held, staging: held, production: held },
  });
  await addProjectMember(projectId, agentUser.id, 'member');
  ownerId = ownerUser.id;
  agentId = agentUser.id;
  owner = await userToken(ownerUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  for (const [name, kind, environment] of [
    [prod, 'k8s', 'prod'],
    [dev, 'k8s', 'dev'],
    [coolify, 'coolify', 'prod'],
  ]) {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
      name,
      approverIds: [ownerId],
      role: 'api',
      kind,
      ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
      environment,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}, 120_000);

describe('each planted exec argv takes its own path on a prod machine (criterion 5)', () => {
  it('a read-only argv runs at once and is read back with its argv, placer, masked output and exit code', async () => {
    const argv = ['php', 'artisan', 'migrate:status'];
    const res = await exec(argv);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const command = res.body.command as View;
    expect(command).toMatchObject({ state: 'approved', mode: 'immediate', approver: null });
    await run(
      command.id,
      true,
      0,
      'Migration name  Ran?\nDB_PASSWORD=Zq7fakePw41xyz\n2026_12_01_create_items  Yes',
    );
    const row = await history(command.id);
    expect(row).toMatchObject({
      state: 'succeeded',
      params: { command: argv },
      actor: { id: agentId, agency: 'agent' },
      approver: null,
      after: { exitCode: 0, timedOut: false },
      exitCode: 0,
    });
    expect(row?.result).toContain('2026_12_01_create_items  Yes');
    expect(row?.result).not.toContain('Zq7fakePw41xyz');
  });

  it('a writing argv no list ever named waits, shows the exact argv to the approver, and is read back with who approved and its exit code', async () => {
    const argv = ['php', 'artisan', 'catalog:migrate', '--force', '--chunk=500'];
    const res = await exec(argv);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const command = res.body.command as View;
    expect(command).toMatchObject({ state: 'waiting_approval', params: { command: argv } });
    const early = await api(agent, 'POST', `${base()}/${command.id}/claim`, {});
    expect(early.status).toBe(409);
    const self = await api(agent, 'POST', `${base()}/${command.id}/approve`, {});
    expect(JSON.stringify(self.body)).toMatch(/SERVER_COMMAND_SELF_APPROVAL|servers\.approve/);
    const ok = await api(owner, 'POST', `${base()}/${command.id}/approve`, {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await run(command.id, false, 2, 'exec in api-0 exited 2: table items is locked');
    const row = await history(command.id);
    expect(row).toMatchObject({
      state: 'failed',
      mode: 'approved',
      params: { command: argv },
      actor: { id: agentId },
      approver: { id: ownerId },
      after: { exitCode: 2, timedOut: false },
    });
  });

  it('a denylisted argv is refused by name and nothing is saved', async () => {
    const before = await count();
    const res = await exec(['sh', '-c', 'cd /var/www && php artisan migrate:fresh --force']);
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('SERVER_COMMAND_ARGV_DENYLISTED');
    expect(JSON.stringify(res.body)).toContain('migrate:fresh');
    expect(await count()).toBe(before);
  });

  it('a credential-bearing argv is refused before saving, naming the secret-reference way', async () => {
    const before = await count();
    const res = await exec(['mysql', '-uroot', '-pZq7fakePw41', 'hub']);
    expect(res.status).toBe(422);
    const body = JSON.stringify(res.body as Body);
    expect(body).toContain('SERVER_COMMAND_PARAM_SECRET');
    expect(body).toContain('secret://<name>');
    expect(body).not.toContain('Zq7fakePw41');
    expect(await count()).toBe(before);
  });
});

describe('every run keeps its exit code as its own field, read back afterwards (criterion 3)', () => {
  async function ran(report: Record<string, unknown>) {
    const res = await exec(['ls', '-la', '/var/www']);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = (res.body.command as View).id;
    expect((res.body.command as View).exitCode).toBeNull();
    const claim = await api(agent, 'POST', `${base()}/${id}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    const done = await api(agent, 'POST', `${base()}/${id}/report`, {
      signature: claim.body.signature,
      ...report,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    return history(id);
  }

  it('a succeeded exec reads its exit code 0, not only its state', async () => {
    const row = await ran({ ok: true, exitCode: 0, result: 'total 0' });
    expect(row).toMatchObject({ state: 'succeeded', exitCode: 0 });
  });

  it('a failed exec reads its exit code as a number, not only inside its result text', async () => {
    const row = await ran({
      ok: false,
      exitCode: 2,
      result: 'exec in api-0 exited 2: no such file',
    });
    expect(row).toMatchObject({ state: 'failed', exitCode: 2 });
  });

  it('an agent that reported the code only in after still has it read as the field', async () => {
    const row = await ran({ ok: true, after: { exitCode: 0, timedOut: false }, result: 'total 0' });
    expect(row).toMatchObject({ state: 'succeeded', exitCode: 0 });
  });

  it('a report naming no exit code reads null, never a guessed 0', async () => {
    const row = await ran({ ok: true, result: 'total 0' });
    expect(row).toMatchObject({ state: 'succeeded', exitCode: null });
  });
});

describe('a denylisted argv never runs, whoever approves (criterion 4)', () => {
  it('refuses the approval of a stored one and closes an approved one at its claim', async () => {
    const waiting = ((await exec(['php', 'artisan', 'queue:retry', 'all'])).body.command as View)
      .id;
    await rows(
      sql`UPDATE server_commands SET params = ${JSON.stringify({ target: 'deployment/api', command: ['php', 'artisan', 'db:wipe'] })}::jsonb WHERE id = ${waiting}`,
    );
    const approve = await api(owner, 'POST', `${base()}/${waiting}/approve`, {});
    expect(JSON.stringify(approve.body)).toContain('SERVER_COMMAND_ARGV_DENYLISTED');

    await rows(
      sql`UPDATE server_commands SET state = 'approved', mode = 'approved', decided_at = now() WHERE id = ${waiting}`,
    );
    const claim = await api(agent, 'POST', `${base()}/${waiting}/claim`, {});
    expect(JSON.stringify(claim.body)).toContain('SERVER_COMMAND_ARGV_DENYLISTED');
    expect((await history(waiting))?.state).toBe('rejected');
  });
});

describe('a set_command and a session line take the same paths, with no client list (criterion 1)', () => {
  async function session(server: string) {
    const grants = `/api/projects/${projectId}/servers/access-grants`;
    const asked = await api(agent, 'POST', grants, {
      server,
      kind: 'root_session',
      scope: { reason: 'run the migration of the catalog' },
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const grantId = (asked.body.grant as { id: string }).id;
    expect((await api(owner, 'POST', `${grants}/${grantId}/approve`, {})).status).toBe(200);
    const opened = await api(agent, 'POST', `/api/projects/${projectId}/servers/sessions`, {
      grantId,
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    return (opened.body.session as { id: string }).id;
  }
  const line = (sessionId: string, l: Record<string, unknown>) =>
    api(agent, 'POST', `/api/projects/${projectId}/servers/session-lines`, { sessionId, line: l });

  it('a set_command whose argv no list named waits for a person on dev where the policy holds it, showing the exact argv', async () => {
    const argv = ['php', 'artisan', 'catalog:work', '--queue=catalog'];
    const res = await api(agent, 'POST', base(), {
      server: dev,
      action: 'set_command',
      params: { target: 'deployment/worker', command: argv },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.command).toMatchObject({
      state: 'waiting_approval',
      params: { command: argv },
    });
    const leak = await api(agent, 'POST', base(), {
      server: dev,
      action: 'set_command',
      params: { target: 'deployment/worker', command: ['php', 'artisan', 'migrate:fresh'] },
    });
    expect(JSON.stringify(leak.body)).toContain('SERVER_COMMAND_ARGV_DENYLISTED');
  });

  it('a session exec line that can write becomes an exec command waiting for approval; a read-only one runs in the session', async () => {
    const id = await session(coolify);
    const argv = ['php', 'artisan', 'catalog:migrate', '--force'];
    const writes = await line(id, { kind: 'exec', target: 'app', command: argv });
    expect(writes.status, JSON.stringify(writes.body)).toBe(202);
    expect(writes.body.command).toMatchObject({
      action: 'exec',
      state: 'waiting_approval',
      params: { command: argv },
      actor: { id: agentId },
    });
    const reads = await line(id, { kind: 'exec', target: 'app', command: ['ls', '-la', '/app'] });
    expect(reads.status, JSON.stringify(reads.body)).toBe(201);
    expect(reads.body.line).toMatchObject({ state: 'pending' });
    const leak = await line(id, {
      kind: 'exec',
      target: 'app',
      command: ['mysql', '-pZq7fakePw41'],
    });
    expect(JSON.stringify(leak.body)).toContain('SERVER_COMMAND_PARAM_SECRET');
    expect(JSON.stringify(leak.body)).not.toContain('Zq7fakePw41');
  });

  it('a kubectl line runs when it reads and is refused by name, with its approval route, when it writes', async () => {
    const id = await session(dev);
    const reads = await line(id, { kind: 'kubectl', argv: ['get', 'pods'] });
    expect(reads.status, JSON.stringify(reads.body)).toBe(201);
    const writes = await line(id, {
      kind: 'kubectl',
      argv: ['scale', 'deployment/api', '--replicas=0'],
    });
    expect(writes.status).toBe(422);
    expect(JSON.stringify(writes.body)).toContain('SERVER_SESSION_LINE_WRITES');
  });
});
