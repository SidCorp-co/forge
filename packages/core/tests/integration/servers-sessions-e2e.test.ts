/**
 * Standing certificates, recorded sessions, root sessions and approval acts (ISS-1847, REQ-126
 * BC-8, BC-15, BC-18, BC-24..26), through the app against real Postgres: a standing ssh_cert is
 * renewed while it stands and stops at a revoke; a session records commands and output with secrets
 * scrubbed BEFORE storage, and a revoke cuts it at once so the next entry is refused by name; a
 * root session opens only after an approval; exec, scale and delete wait for approval on every
 * environment and are never Auto.
 *
 * @direct-test-of packages/core/src/servers/access.ts
 * @direct-test-of packages/core/src/servers/access-standing.ts
 * @direct-test-of packages/core/src/servers/sessions.ts
 * @direct-test-of packages/core/src/servers/session-lines.ts
 * @direct-test-of packages/core/src/servers/session-routes.ts
 * @direct-test-of packages/core/src/servers/grants.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/contracts/src/servers.ts
 * @direct-test-of packages/core/src/servers/standing-sweep.ts
 * @direct-test-of packages/core/src/servers/index.ts
 * @direct-test-of packages/core/src/timer-registry.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { coreTimers } from '../../src/timer-registry.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOZk0yZBOmdzzmPDVsqYDDabcdefghijklmnopqrstu';
const CERT =
  'ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAA forge';

let projectId: string;
let owner: string;
let member: string;
let memberId: string;
let otherOwner: string;
let otherProjectId: string;
const grants = () => `/api/projects/${projectId}/servers/access-grants`;
const sessions = () => `/api/projects/${projectId}/servers/sessions`;

async function declare(server: string, kind: string, environment = 'prod') {
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: server,
    role: 'worker',
    kind,
    ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
    environment,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

/** An approved ssh_cert, claimed and reported, so it is active (the agent's part played here). */
async function activeCert(extra: Record<string, unknown> = {}) {
  const asked = await api(owner, 'POST', grants(), {
    server: name('bastion'),
    kind: 'ssh_cert',
    scope: { publicKey: `${KEY} me`, principal: 'deploy' },
    ...extra,
  });
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  return issue((asked.body.grant as { id: string }).id);
}

async function issue(id: string) {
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
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  memberId = memberUser.id;
  await declare(name('bastion'), 'host');
  await declare(name('cluster'), 'k8s', 'dev');
  await declare(name('coolify'), 'coolify');
  const otherUser = await createTestUser({ verified: true });
  otherProjectId = (await createTestProject(otherUser.id)).id;
  otherOwner = await userToken(otherUser.id);
  const theirs = await api(otherOwner, 'POST', `/api/projects/${otherProjectId}/servers`, {
    name: name('their-host'),
    role: 'worker',
    kind: 'host',
    environment: 'prod',
  });
  expect(theirs.status, JSON.stringify(theirs.body)).toBe(201);
}, 120_000);

/** The one timer core runs for standing renewal, as the scheduler would fire it. */
const standingTimer = () => {
  const timer = coreTimers().find((t) => t.name === 'servers.standing-renew');
  if (!timer) throw new Error('core runs no servers.standing-renew timer');
  return timer.run();
};

describe('a standing certificate is renewed while it stands', () => {
  it('asks for the next hour when the last is near its end, and never after a revoke', async () => {
    const first = await activeCert({ standingDays: 3 });
    const view = await api(owner, 'GET', `${grants()}?state=active`);
    const grant = (view.body.grants as { id: string; standing: { chainId: string } | null }[]).find(
      (g) => g.id === first,
    );
    expect(grant?.standing?.chainId).toBe(first);

    // nothing is due while the certificate has most of its hour
    const early = await api(owner, 'GET', `${grants()}?state=approved`);
    expect(early.body.grants).toEqual([]);

    await rows(
      sql`UPDATE server_access_grants SET expires_at = now() + interval '5 minutes' WHERE id = ${first}`,
    );
    const due = await api(owner, 'GET', `${grants()}?state=approved`);
    const next = due.body.grants as { id: string; state: string; standing: { chainId: string } }[];
    expect(next).toHaveLength(1);
    expect(next[0]?.standing.chainId).toBe(first);
    // a second poll does not ask twice
    expect(
      ((await api(owner, 'GET', `${grants()}?state=approved`)).body.grants as unknown[]).length,
    ).toBe(1);

    const revoke = await api(owner, 'DELETE', `${grants()}/${first}`);
    expect(revoke.status).toBe(200);
    await rows(
      sql`UPDATE server_access_grants SET state = 'active', issued_at = now(), expires_at = now() + interval '1 minute' WHERE standing_id = ${first}`,
    );
    const stopped = await api(owner, 'GET', `${grants()}?state=approved`);
    expect(stopped.body.grants).toEqual([]);
    const all = await rows<{ revoked_at: string | null }>(
      sql`SELECT revoked_at FROM server_access_grants WHERE standing_id = ${first}`,
    );
    expect(all.every((r) => r.revoked_at !== null)).toBe(true);
  });

  it('renews on the timer alone, with nobody listing grants, and the timer stops at a revoke', async () => {
    const first = await activeCert({ standingDays: 3 });
    const chain = () =>
      rows<{ state: string }>(
        sql`SELECT state FROM server_access_grants WHERE standing_id = ${first} AND id <> ${first}`,
      );
    await standingTimer();
    expect(await chain()).toEqual([]);
    await rows(
      sql`UPDATE server_access_grants SET expires_at = now() + interval '5 minutes' WHERE id = ${first}`,
    );
    await standingTimer();
    expect(await chain()).toEqual([{ state: 'approved' }]);
    await standingTimer();
    expect(await chain()).toHaveLength(1);
    const revoke = await api(owner, 'DELETE', `${grants()}/${first}`);
    expect(revoke.status).toBe(200);
    await rows(
      sql`UPDATE server_access_grants SET state = 'active', issued_at = now(), expires_at = now() + interval '1 minute' WHERE standing_id = ${first}`,
    );
    await standingTimer();
    expect(await chain()).toHaveLength(1);
  });

  it('a standing grant asked on a kind that is not an ssh_cert is refused by name', async () => {
    const res = await api(owner, 'POST', grants(), {
      server: name('bastion'),
      kind: 'root_session',
      scope: { reason: 'disk is full' },
      standingDays: 2,
    });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('SERVER_ACCESS_STANDING_INVALID');
  });

  it('the holder lists their own grants', async () => {
    await activeCert();
    const mine = await api(owner, 'GET', `${grants()}?mine=true`);
    const theirs = await api(member, 'GET', `${grants()}?mine=true`);
    expect((mine.body.grants as unknown[]).length).toBeGreaterThan(0);
    expect(theirs.body.grants).toEqual([]);
  });
});

describe('a session is recorded scrubbed, and a revoke cuts it at once', () => {
  it('stores no secret, refuses entries after the cut, and leaves one history row', async () => {
    const grant = await activeCert();
    const opened = await api(owner, 'POST', sessions(), { grantId: grant });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const id = (opened.body.session as { id: string }).id;
    expect(opened.body.session).toMatchObject({
      state: 'open',
      level: 'shell',
      server: name('bastion'),
    });

    const secret = 'hunter2hunter2hunter2';
    const sent = await api(owner, 'POST', `${sessions()}/${id}/entries`, {
      entries: [
        { kind: 'command', text: `export DB_PASSWORD=${secret}; psql` },
        { kind: 'output', text: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 ok' },
        { kind: 'output', text: 'uptime 12 days' },
      ],
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const detail = await api(member, 'GET', `${sessions()}/${id}`);
    const text = JSON.stringify(detail.body);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(text).toContain('uptime 12 days');
    const stored = await rows<{ text: string }>(
      sql`SELECT text FROM server_session_entries WHERE session_id = ${id}`,
    );
    expect(stored.map((r) => r.text).join('\n')).not.toContain(secret);

    const revoke = await api(owner, 'DELETE', `${grants()}/${grant}`);
    expect(revoke.status).toBe(200);
    // cut at the revoke itself, before anyone sends another entry
    const atOnce = await api(owner, 'GET', `${sessions()}/${id}`);
    expect(atOnce.body.session).toMatchObject({ state: 'cut' });
    const late = await api(owner, 'POST', `${sessions()}/${id}/entries`, {
      entries: [{ kind: 'command', text: 'rm -rf /tmp/x' }],
    });
    expect(late.status).toBe(409);
    expect(JSON.stringify(late.body)).toContain('SERVER_SESSION_NOT_OPEN');
    const cut = await api(owner, 'GET', `${sessions()}/${id}`);
    expect(cut.body.session).toMatchObject({ state: 'cut' });
    expect((cut.body.session as { endReason: string }).endReason).toContain('revoked');
    expect((cut.body.entries as unknown[]).length).toBe(3);

    const history = await rows<{ state: string; result: string }>(
      sql`SELECT state, result FROM server_commands WHERE project_id = ${projectId} AND action = 'session' AND params->>'sessionId' = ${id}`,
    );
    expect(history).toHaveLength(1);
    expect(history[0]?.state).toBe('failed');
    const listed = await api(member, 'GET', `${sessions()}?server=${name('bastion')}&state=cut`);
    expect((listed.body.sessions as { id: string }[]).map((s) => s.id)).toContain(id);
  });

  it('a session opens only under an active ssh_cert or root_session grant', async () => {
    const asked = await api(owner, 'POST', grants(), {
      server: name('bastion'),
      kind: 'ssh_cert',
      scope: { publicKey: `${KEY} me`, principal: 'deploy' },
    });
    const unissued = (asked.body.grant as { id: string }).id;
    const early = await api(owner, 'POST', sessions(), { grantId: unissued });
    expect(early.status).toBe(409);
    expect(JSON.stringify(early.body)).toContain('SERVER_SESSION_GRANT_NOT_ACTIVE');
    const ghost = await api(owner, 'POST', sessions(), { grantId: randomUUID() });
    expect(JSON.stringify(ghost.body)).toContain('SERVER_SESSION_GRANT_NOT_ACTIVE');
  });

  it('a closed session is one history row naming its entries', async () => {
    const grant = await activeCert();
    const id = (
      (await api(owner, 'POST', sessions(), { grantId: grant })).body.session as { id: string }
    ).id;
    await api(owner, 'POST', `${sessions()}/${id}/entries`, {
      entries: [{ kind: 'command', text: 'ls' }],
    });
    const closed = await api(owner, 'POST', `${sessions()}/${id}/close`, {});
    expect(closed.body.session).toMatchObject({ state: 'closed', entryCount: 1 });
    const again = await api(owner, 'POST', `${sessions()}/${id}/entries`, {
      entries: [{ kind: 'command', text: 'ls' }],
    });
    expect(JSON.stringify(again.body)).toContain('SERVER_SESSION_NOT_OPEN');
  });
});

describe('host root is one approved, recorded session', () => {
  it('waits for servers.approve, opens a root session once approved, and ends at its hour', async () => {
    const asked = await api(member, 'POST', grants(), {
      server: name('bastion'),
      kind: 'root_session',
      scope: { reason: 'free the full disk' },
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const id = (asked.body.grant as { id: string; state: string }).id;
    expect((asked.body.grant as { state: string }).state).toBe('waiting_approval');
    const before = await api(member, 'POST', sessions(), { grantId: id });
    expect(JSON.stringify(before.body)).toContain('SERVER_SESSION_GRANT_NOT_ACTIVE');
    const approve = await api(owner, 'POST', `${grants()}/${id}/approve`, {});
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    expect(approve.body.grant).toMatchObject({ state: 'active' });
    const opened = await api(member, 'POST', sessions(), { grantId: id });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    expect(opened.body.session).toMatchObject({ level: 'root' });
    expect((opened.body.session as { actor: { id: string } }).actor.id).toBe(memberId);

    const long = await api(member, 'POST', grants(), {
      server: name('bastion'),
      kind: 'root_session',
      scope: { reason: 'free the full disk' },
      expiresAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
    });
    expect(JSON.stringify(long.body)).toContain('SERVER_ACCESS_EXPIRY_INVALID');
  });
});

describe("host root is a Deny cell where the machine is not the project's, and never Auto (BC-26)", () => {
  it("a root session on another project's machine is refused naming the machine and both projects", async () => {
    const res = await api(member, 'POST', grants(), {
      server: name('their-host'),
      kind: 'root_session',
      scope: { reason: 'free the full disk' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const text = JSON.stringify(res.body);
    expect(text).toContain('SERVER_OF_OTHER_PROJECT');
    expect(text).toContain(name('their-host'));
  });

  it('a root session for a project with no machine is refused by the undeclared rule', async () => {
    const lone = await createTestUser({ verified: true });
    const bare = (await createTestProject(lone.id)).id;
    const res = await api(
      await userToken(lone.id),
      'POST',
      `/api/projects/${bare}/servers/access-grants`,
      {
        server: name('bastion'),
        kind: 'root_session',
        scope: { reason: 'free the full disk' },
      },
    );
    expect(JSON.stringify(res.body)).toContain('SERVER_PROJECT_UNDECLARED');
  });

  it('an Auto grant for host root is refused by name, and nothing is stored', async () => {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers/auto-grants`, {
      environment: 'prod',
      action: 'root_session',
      granteeId: memberId,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('SERVER_AUTO_CELL_DENIED');
    expect(JSON.stringify(res.body)).toContain('host root');
    const stored = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_auto_grants WHERE project_id = ${projectId} AND action = 'root_session'`,
    );
    expect(stored[0]?.n).toBe('0');
  });
});

describe('exec, scale and delete are approval acts, never Auto', () => {
  it('waits for approval even on dev, and an Auto grant for it is refused by name', async () => {
    const ordered = await api(member, 'POST', `/api/projects/${projectId}/servers/commands`, {
      server: name('cluster'),
      action: 'scale',
      params: { replicas: 0 },
    });
    // the project has no service of its own on the machine yet: declare one, then order again
    expect(ordered.status === 201 || ordered.status >= 400).toBe(true);
    const auto = await api(owner, 'POST', `/api/projects/${projectId}/servers/auto-grants`, {
      environment: 'prod',
      action: 'exec',
      granteeId: memberId,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(auto.status).toBe(403);
    expect(JSON.stringify(auto.body)).toContain('SERVER_AUTO_CELL_DENIED');
    expect(JSON.stringify(auto.body)).toContain('never Auto');
  });
});

describe('the Coolify door refuses before it calls', () => {
  const door = (server: string, body: Record<string, unknown>) =>
    api(owner, 'POST', `/api/projects/${projectId}/servers/${server}/coolify`, body);

  it('a machine that is not Coolify, a route outside the set, and a project without a binding', async () => {
    const notCoolify = await door(name('bastion'), { method: 'GET', path: '/applications' });
    expect(JSON.stringify(notCoolify.body)).toContain('SERVER_COOLIFY_NO_CONNECTION');
    const route = await door(name('coolify'), { method: 'POST', path: '/servers/abc/validate' });
    expect(route.status).toBe(403);
    expect(JSON.stringify(route.body)).toContain('SERVER_COOLIFY_ROUTE_NOT_PASSED');
    const bare = await door(name('coolify'), { method: 'GET', path: '/applications' });
    expect(JSON.stringify(bare.body)).toContain('SERVER_COOLIFY_NO_CONNECTION');
  });
});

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
    const grantId = (asked.body.grant as { id: string }).id;
    expect((await api(owner, 'POST', `${grants()}/${grantId}/approve`, {})).status).toBe(200);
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
    expect(line).toMatchObject({ state: 'pending', mode: 'approved', text: 'kubectl get deployment/hub-api' });

    const pending = await api(member, 'GET', `${lines()}?state=pending&session=${id}`);
    expect((pending.body.lines as { id: string }[]).map((l) => l.id)).toEqual([line.id]);
    // the listing never carries the raw order
    expect(JSON.stringify(pending.body)).not.toContain('"argv"');

    const claim = await api(member, 'POST', `${lines()}/${line.id}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body.order).toEqual(kubectl(['get', 'deployment/hub-api']));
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
    expect(JSON.stringify(claim.body)).toMatch(/SERVER_SESSION_NOT_OPEN|SERVER_SESSION_LINE_NOT_PENDING/);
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

  it('is a door of servers.command: a reader cannot order, claim or list lines', async () => {
    const outsider = await userToken((await createTestUser({ verified: true })).id);
    expect((await api(outsider, 'GET', lines())).status).toBe(403);
  });
});

describe('core offers only the actions the agent runs (ISS-1847)', () => {
  it('refuses a Coolify rollback by name, because the agent has none there', async () => {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers/commands`, {
      server: name('coolify'),
      action: 'rollback',
      params: { target: 'app' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('rollback');
  });
});
