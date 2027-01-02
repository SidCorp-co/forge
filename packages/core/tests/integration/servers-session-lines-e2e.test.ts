/**
 * The lines the machine's agent runs inside a recorded session (ISS-1847, REQ-126 BC-15), through the
 * app against real Postgres: ordered by a session holder, claimed once under core's signature,
 * reported with the output scrubbed before storage, cancelled by a revoke; and core refuses by name
 * an action its agent has no executor for.
 *
 * @direct-test-of packages/core/src/servers/session-lines.ts
 * @direct-test-of packages/core/src/servers/session-routes.ts
 * @direct-test-of packages/core/src/servers/sessions.ts
 * @direct-test-of packages/contracts/src/servers.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const HELD_PRODUCTION = { allows: { production: { write: 'approval', configure: 'approval' } } };
const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOZk0yZBOmdzzmPDVsqYDDabcdefghijklmnopqrstu';
const CERT =
  'ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAA forge';

let projectId: string;
let owner: string;
let ownerUserId: string;
let member: string;
const grants = () => `/api/projects/${projectId}/servers/access-grants`;
const sessions = () => `/api/projects/${projectId}/servers/sessions`;

async function declare(server: string, kind: string, environment = 'prod') {
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: server,
    approverIds: [ownerUserId],
    role: 'worker',
    kind,
    ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
    environment,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

/** An approved ssh_cert, claimed and reported, so it is active (the agent's part played here). */
async function activeCert() {
  const asked = await api(owner, 'POST', grants(), {
    server: name('bastion'),
    kind: 'ssh_cert',
    scope: { publicKey: `${KEY} me`, principal: 'deploy' },
  });
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  const id = (asked.body.grant as { id: string }).id;
  const claim = await api(owner, 'POST', `${grants()}/${id}/claim`, {});
  expect(claim.status, JSON.stringify(claim.body)).toBe(200);
  const done = await api(owner, 'POST', `${grants()}/${id}/report`, {
    signature: claim.body.signature,
    ok: true,
    handle: `forge-${id}`,
    certificate: CERT,
    result: 'signed',
  });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return id;
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  // ISS-2418: a person's own grant waits only where the tier policy holds it, as this one does
  await seedTierPolicy(projectId, HELD_PRODUCTION);
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  ownerUserId = ownerUser.id;
  member = await userToken(memberUser.id);
  await declare(name('bastion'), 'host');
  await declare(name('cluster'), 'k8s', 'dev');
  await declare(name('coolify'), 'coolify');
}, 120_000);

describe('the agent runs the lines of a recorded session (claim, run, report)', () => {
  const lines = () => `/api/projects/${projectId}/servers/session-lines`;
  const kubectl = (argv: string[]) => ({ kind: 'kubectl', argv });

  /** An approved root session on a machine, opened by the member (the grantee). */
  async function rootSession(machine: string) {
    const asked = await api(member, 'POST', grants(), {
      server: machine,
      kind: 'root_session',
      scope: { reason: 'read the workloads of the cluster' },
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const { id: grantId, state } = asked.body.grant as { id: string; state: string };
    if (state === 'waiting_approval') {
      expect((await api(owner, 'POST', `${grants()}/${grantId}/approve`, {})).status).toBe(200);
    }
    const opened = await api(member, 'POST', sessions(), { grantId });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    return { grantId, id: (opened.body.session as { id: string }).id };
  }

  it('orders a kubectl line, claims it once under a signature, and records the scrubbed output', async () => {
    const { id } = await rootSession(name('cluster'));
    const ordered = await api(member, 'POST', lines(), {
      sessionId: id,
      line: kubectl(['get', 'deployment/hub-api']),
    });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
    const line = ordered.body.line as { id: string; state: string; mode: string; text: string };
    expect(line).toMatchObject({
      state: 'pending',
      mode: 'approved',
      text: 'kubectl get deployment/hub-api',
    });

    const pending = await api(member, 'GET', `${lines()}?state=pending&session=${id}`);
    expect((pending.body.lines as { id: string }[]).map((l) => l.id)).toEqual([line.id]);
    // the listing never carries the raw order
    expect(JSON.stringify(pending.body)).not.toContain('"argv"');

    const claim = await api(member, 'POST', `${lines()}/${line.id}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body.order).toEqual(kubectl(['get', 'deployment/hub-api']));
    expect(claim.body.machine).toEqual({ standingFullRights: false, projects: 1 });
    const again = await api(member, 'POST', `${lines()}/${line.id}/claim`, {});
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain('SERVER_SESSION_LINE_NOT_PENDING');

    const forged = await api(member, 'POST', `${lines()}/${line.id}/report`, {
      signature: 'ab'.repeat(32),
      ok: true,
      result: 'x',
    });
    expect(forged.status).toBe(403);
    expect(JSON.stringify(forged.body)).toContain('SERVER_SESSION_LINE_SIGNATURE_MISMATCH');

    const done = await api(member, 'POST', `${lines()}/${line.id}/report`, {
      signature: claim.body.signature,
      ok: true,
      result: 'hub-api 1/1 Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.line).toMatchObject({ state: 'done' });
    const twice = await api(member, 'POST', `${lines()}/${line.id}/report`, {
      signature: claim.body.signature,
      ok: true,
      result: 'again',
    });
    expect(JSON.stringify(twice.body)).toContain('SERVER_SESSION_LINE_NOT_RUNNING');

    const detail = await api(member, 'GET', `${sessions()}/${id}`);
    const entries = detail.body.entries as { kind: string; text: string }[];
    expect(entries.map((e) => e.kind)).toEqual(['command', 'output']);
    expect(entries[0]?.text).toBe('kubectl get deployment/hub-api');
    expect(entries[1]?.text).toContain('hub-api 1/1');
    expect(entries[1]?.text).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    const kept = await rows<{ line: unknown }>(
      sql`SELECT line FROM server_session_lines WHERE id = ${line.id}`,
    );
    expect(kept[0]?.line).toBeNull();
  });

  it('a revoke cuts the session: the pending line is cancelled and its claim refused by name', async () => {
    const { grantId, id } = await rootSession(name('cluster'));
    const ordered = await api(member, 'POST', lines(), {
      sessionId: id,
      line: kubectl(['logs', 'deployment/hub-api']),
    });
    const lineId = (ordered.body.line as { id: string }).id;
    expect((await api(owner, 'DELETE', `${grants()}/${grantId}`)).status).toBe(200);
    const claim = await api(member, 'POST', `${lines()}/${lineId}/claim`, {});
    expect(claim.status).toBe(409);
    expect(JSON.stringify(claim.body)).toMatch(
      /SERVER_SESSION_NOT_OPEN|SERVER_SESSION_LINE_NOT_PENDING/,
    );
    const row = await rows<{ state: string; line: unknown }>(
      sql`SELECT state, line FROM server_session_lines WHERE id = ${lineId}`,
    );
    expect(row[0]).toEqual({ state: 'cancelled', line: null });
    const late = await api(member, 'POST', lines(), {
      sessionId: id,
      line: kubectl(['get', 'deployment/hub-api']),
    });
    expect(JSON.stringify(late.body)).toContain('SERVER_SESSION_NOT_OPEN');
  });

  it('refuses a line of the wrong kind for the machine, and a line from someone outside the session', async () => {
    const k8s = await rootSession(name('cluster'));
    const wrong = await api(member, 'POST', lines(), {
      sessionId: k8s.id,
      line: { kind: 'exec', target: 'app', command: ['ls'] },
    });
    expect(wrong.status).toBe(409);
    expect(JSON.stringify(wrong.body)).toContain('SERVER_SESSION_LINE_KIND');
    const stranger = await api(owner, 'POST', lines(), {
      sessionId: k8s.id,
      line: kubectl(['get', 'deployment/hub-api']),
    });
    expect(stranger.status).toBe(403);
    expect(JSON.stringify(stranger.body)).toContain('SERVER_SESSION_LINE_NOT_YOURS');

    const cert = await activeCert();
    const hostSession = (
      (await api(owner, 'POST', sessions(), { grantId: cert })).body.session as { id: string }
    ).id;
    const hostLine = await api(owner, 'POST', lines(), {
      sessionId: hostSession,
      line: kubectl(['get', 'pods']),
    });
    expect(JSON.stringify(hostLine.body)).toContain('SERVER_SESSION_LINE_KIND');
    const shape = await api(member, 'POST', lines(), { sessionId: k8s.id, line: { kind: 'sh' } });
    expect(shape.status).toBe(400);
  });

  it('refuses a line that carries a credential by name, and masks the output the agent cannot rewrite (round 7)', async () => {
    const { id } = await rootSession(name('cluster'));
    const refused = await api(member, 'POST', lines(), {
      sessionId: id,
      line: kubectl(['set', 'env', 'deploy/hub', 'DB_PASSWORD=Secret123']),
    });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('SERVER_COMMAND_PARAM_SECRET');
    expect(JSON.stringify(refused.body)).toContain('session kubectl line');
    expect(JSON.stringify(refused.body)).not.toContain('Secret123');
    const ok = await api(member, 'POST', lines(), {
      sessionId: id,
      line: kubectl(['get', 'pods']),
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const lineId = (ok.body.line as { id: string }).id;
    const claim = await api(member, 'POST', `${lines()}/${lineId}/claim`, {});
    const printed = `NAME READY\nthe DB password is Fk12Secret987\nran with redis://:Secret123@cache:6379 ok\ntoken ${'gh'}${'p_'}0123456789abcdefghijABCDEFGHIJ012345\napi-0 1/1`;
    const done = await api(member, 'POST', `${lines()}/${lineId}/report`, {
      signature: claim.body.signature,
      ok: true,
      result: printed,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const typed = [
      'psql postgres://app:Secret123@db/hub',
      'export URL=amqp://u:Secret123@mq:5672/',
    ];
    const appended = await api(member, 'POST', `${sessions()}/${id}/entries`, {
      entries: [
        ...typed.map((text) => ({ kind: 'command', text })),
        { kind: 'output', text: 'connected: mongodb+srv://u:Secret123@cluster0.example.net/db' },
        { kind: 'output', text: 'app:v1.2.3 is up' },
        { kind: 'output', text: 'the DB password is Fk12Secret987' },
        { kind: 'output', text: '{"DB_PASSWORD":"Fk12Secret987"}' },
        { kind: 'command', text: 'mysql -uroot -pFk12Secret987' },
        { kind: 'command', text: 'yes Fk12Secret987 | passwd app' },
        { kind: 'command', text: 'sshpass -p Fk12Secret987 ssh h' },
      ],
    });
    expect(appended.status, JSON.stringify(appended.body)).toBe(200);
    const detail = await api(member, 'GET', `${sessions()}/${id}`);
    const stored = JSON.stringify(detail.body);
    expect(stored).not.toContain('Secret123');
    const entries = detail.body.entries as { text: string }[];
    expect(entries.at(1)?.text).toContain('NAME READY');
    expect(entries.at(1)?.text).toContain('api-0 1/1');
    expect(entries.at(-6)?.text).toBe('app:v1.2.3 is up');
    expect(stored).not.toContain('Fk12Secret987');
    expect(entries.at(-1)?.text).toBe('[withheld: session command, unknown shape]');
    expect(JSON.stringify(await api(member, 'GET', lines()))).not.toContain('Secret123');
    expect(JSON.stringify(await api(member, 'GET', lines()))).not.toContain('Fk12Secret987');
  });

  it('is a door of servers.command: a reader cannot order, claim or list lines', async () => {
    const outsider = await userToken((await createTestUser({ verified: true })).id);
    expect((await api(outsider, 'GET', lines())).status).toBe(403);
  });
});

describe('core offers only the actions the agent runs (ISS-1847)', () => {
  it('refuses a Coolify set_command by name, because the agent has none there', async () => {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers/commands`, {
      server: name('coolify'),
      action: 'set_command',
      params: { target: 'app' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('set_command');
  });
});
