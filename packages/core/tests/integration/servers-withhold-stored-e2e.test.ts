/**
 * What a machine reported before the typed-shape rule is withheld AT REST by the boot backfill
 * (ISS-1847 BC-8, round 12), against real Postgres: a raw planted value in a command's before,
 * after and result, a grant's result and certificate comment, and a session entry is replaced in
 * the table itself and counted per table; a legal row is left untouched; a second run does nothing.
 *
 * @direct-test-of packages/core/src/servers/withhold-stored.ts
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
  'ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAA';
const V = 'Fk12Secret987';

let projectId: string;
let owner: string;
let ownerUserId: string;
let member: string;
let run: typeof import('../../src/servers/index.js').runWithholdStoredReportsOnce;
const grants = () => `/api/projects/${projectId}/servers/access-grants`;
const sessions = () => `/api/projects/${projectId}/servers/sessions`;

async function reportedCommand(legal: boolean): Promise<string> {
  const ordered = await api(member, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server: name('dev-k8s'),
    action: 'status',
    params: { target: 'deployment/worker' },
  });
  const id = (ordered.body.command as { id: string }).id;
  const base = `/api/projects/${projectId}/servers/commands/${id}`;
  const claim = await api(member, 'POST', `${base}/claim`, {});
  const done = await api(member, 'POST', `${base}/report`, {
    signature: claim.body.signature,
    ok: true,
    after: { replicas: legal ? 2 : 1 },
    result: legal ? 'scaled to 2, exit 0' : 'status read',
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
  for (const [n, kind, env] of [
    [name('dev-k8s'), 'k8s', 'dev'],
    [name('bastion'), 'host', 'prod'],
  ] as const) {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
      name: n,
      approverIds: [ownerUserId],
      role: 'worker',
      kind,
      ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
      environment: env,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  ({ runWithholdStoredReportsOnce: run } = await import('../../src/servers/index.js'));
}, 120_000);

describe('stored machine reports are withheld at rest, once', () => {
  it('replaces a planted DB_PASSWORD row in every table, counts it, and leaves a legal row alone', async () => {
    const rawId = await reportedCommand(false);
    const legalId = await reportedCommand(true);
    await rows(
      sql`UPDATE server_commands SET "before" = ${JSON.stringify({ DB_PASSWORD: V, replicas: 1 })}::jsonb, "after" = ${JSON.stringify({ API_TOKEN: `tok${V}` })}::jsonb, result = ${`set; the DB password is now ${V}`} WHERE id = ${rawId}`,
    );

    // a grant with a raw result and a certificate comment
    const asked = await api(owner, 'POST', grants(), {
      server: name('bastion'),
      kind: 'ssh_cert',
      scope: { publicKey: `${KEY} me`, principal: 'deploy' },
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const grantId = (asked.body.grant as { id: string }).id;
    const claim = await api(owner, 'POST', `${grants()}/${grantId}/claim`, {});
    const done = await api(owner, 'POST', `${grants()}/${grantId}/report`, {
      signature: claim.body.signature,
      ok: true,
      handle: `forge-${grantId}`,
      certificate: CERT,
      result: 'signed',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await rows(
      sql`UPDATE server_access_grants SET certificate = ${`${CERT} pw=${V}`}, result = ${`issued; temp password ${V}`} WHERE id = ${grantId}`,
    );

    // a session with a raw entry and a legal one
    const asked2 = await api(member, 'POST', grants(), {
      server: name('bastion'),
      kind: 'root_session',
      scope: { reason: 'read the workloads of the cluster' },
    });
    const sessionGrant = (asked2.body.grant as { id: string }).id;
    expect((await api(owner, 'POST', `${grants()}/${sessionGrant}/approve`, {})).status).toBe(200);
    const opened = await api(member, 'POST', sessions(), { grantId: sessionGrant });
    const sessionId = (opened.body.session as { id: string }).id;
    const appended = await api(member, 'POST', `${sessions()}/${sessionId}/entries`, {
      entries: [
        { kind: 'output', text: 'ok, 3 workers ready' },
        { kind: 'output', text: 'placeholder' },
      ],
    });
    expect(appended.status, JSON.stringify(appended.body)).toBe(200);
    await rows(
      sql`UPDATE server_session_entries SET text = ${`mysql -uroot -p${V}`} WHERE session_id = ${sessionId} AND seq = 1`,
    );

    await rows(sql`DELETE FROM backfill_markers WHERE key = 'servers-withhold-stored-reports'`);
    const report = await run();
    expect(report).not.toBeNull();
    expect(report?.changed.server_commands).toBeGreaterThanOrEqual(1);
    expect(report?.changed.server_access_grants).toBeGreaterThanOrEqual(1);
    expect(report?.changed.server_session_entries).toBeGreaterThanOrEqual(1);

    const raw = await rows<{ b: string; a: string; r: string }>(
      sql`SELECT "before"::text AS b, "after"::text AS a, result AS r FROM server_commands WHERE id = ${rawId}`,
    );
    expect(`${raw[0]?.b}${raw[0]?.a}${raw[0]?.r}`).not.toContain(V);
    expect(raw[0]?.b).toContain('[withheld: k8s status before, secret-named field]');
    expect(raw[0]?.r).toBe('[withheld: k8s status result, unknown shape]');
    const legal = await rows<{ a: string; r: string }>(
      sql`SELECT "after"::text AS a, result AS r FROM server_commands WHERE id = ${legalId}`,
    );
    expect(legal[0]).toEqual({ a: '{"replicas": 2}', r: 'scaled to 2, exit 0' });

    const grant = await rows<{ c: string; r: string }>(
      sql`SELECT certificate AS c, result AS r FROM server_access_grants WHERE id = ${grantId}`,
    );
    expect(`${grant[0]?.c}${grant[0]?.r}`).not.toContain(V);
    expect(grant[0]?.c.startsWith(CERT)).toBe(true);

    const entries = await rows<{ seq: number; text: string }>(
      sql`SELECT seq, text FROM server_session_entries WHERE session_id = ${sessionId} ORDER BY seq`,
    );
    expect(entries[0]?.text).toBe('ok, 3 workers ready');
    expect(entries[1]?.text).toBe('[withheld: session output, unknown shape]');

    // a marker is set: a second run does nothing
    expect(await run()).toBeNull();
  });
});
