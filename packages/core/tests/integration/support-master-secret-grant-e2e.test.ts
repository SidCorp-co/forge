import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
  process.env.CORS_ORIGINS ??= 'http://web.forge.test';
});

import { randomUUID } from 'node:crypto';
import { app } from '../../src/index.js';
import { api } from '../helpers/api.js';
import { ecosystemDoc } from '../helpers/ecosystem-world.js';
import { createTestProject, rows } from '../helpers/factories.js';
import { supportMaster } from '../helpers/support-master.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-secret-grants.ts
// @direct-test-of packages/core/src/support/master-secret-link.ts
// @direct-test-of packages/core/src/support/master-fix-route.ts
// @direct-test-of packages/core/src/support/secret-asks.ts
// @direct-test-of packages/core/src/support/secret-write.ts
// @direct-test-of packages/core/src/support/secret-link.ts
// @direct-test-of packages/core/src/project-config/variables-grant.ts

// ISS-2430 (REQ-175, FB-1934): an address lasting the hours the asker sets, or a grant to a peer's master.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
const VALUE = 'pw_the_peer_writes_this_once_7d2e';
let hubId = '';
let hubSlug = '';
let peerId = '';
let peerSlug = '';
let strayId = '';
let straySlug = '';
let thread = '';
let token = '';
let hubMaster = '';
let peer = { userId: '', token: '' };
let stray = '';

const ask = (body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${hubId}/support/master-secret-links`, {
    rid: w.chat?.rid,
    thread,
    why: 'sign in as the testing admin the peer creates',
    kind: 'testing',
    profile: 'staging',
    actor: 'admin',
    presign: true,
    ...body,
  });
const grants = (projectId: string, as: string) =>
  api(as, 'GET', `/api/projects/${projectId}/support/master-secret-grants`);
const putAt = (writeAt: string, as: string) =>
  app.fetch(
    new Request(`http://forge.test${writeAt.replace(/^PUT /, '')}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${as}` },
      body: VALUE,
    }),
  );
const putUrl = (url: string) =>
  app.fetch(
    new Request(`http://forge.test${new URL(url).pathname}`, { method: 'PUT', body: VALUE }),
  );
const said = (body: unknown) => JSON.stringify(body);
type AuditRow = {
  actor: string | null;
  agency: string | null;
  detail: Record<string, unknown>;
  at: string;
};
const audit = async (via: string) =>
  (
    (await api(w.owner, 'GET', `/api/projects/${hubId}/variables/events`)).body as {
      events: AuditRow[];
    }
  ).events.filter((e) => e.detail.via === via);

async function inOneEcosystem(orgId: string, ids: string[]) {
  const eco = randomUUID();
  const code = `S${eco.slice(0, 4).toUpperCase()}`;
  const doc = ecosystemDoc(orgId, `secrets-${eco.slice(0, 8)}`, code);
  doc.ecosystem.id = eco;
  doc.visibility.members = 'all';
  await rows(sql`INSERT INTO ecosystems (id, slug, channel_code, steward_org_id, revision, document, updated_by)
    VALUES (${eco}, ${doc.ecosystem.slug}, ${code}, ${orgId}, 1, ${JSON.stringify(doc)}::jsonb, ${w.ownerId})`);
  for (const id of ids) {
    await rows(sql`INSERT INTO ecosystem_memberships (ecosystem_id, project_id, state, invited_by, decided_by, decided_at)
      VALUES (${eco}, ${id}, 'active', ${w.ownerId}, ${w.ownerId}, now())`);
  }
}

beforeAll(async () => {
  await w.start();
  const chat = w.chat as NonNullable<typeof w.chat>;
  const [home] = await rows<{ slug: string; org_id: string }>(
    sql`SELECT slug, org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const orgId = String(home?.org_id);
  ({ id: hubId, slug: hubSlug } = await createTestProject(w.ownerId, { orgId, name: 'Hub' }));
  ({ id: peerId, slug: peerSlug } = await createTestProject(w.ownerId, { orgId, name: 'Peer' }));
  ({ id: strayId, slug: straySlug } = await createTestProject(w.ownerId, { orgId, name: 'Stray' }));
  await w.bindTarget({
    rids: [chat.rid],
    masterVoice: { projects: [String(home?.slug), hubSlug], readers: 'users' },
  });
  await rows(sql`INSERT INTO project_testing_profiles (project_id, profile_id, revision, document, updated_by)
    VALUES (${hubId}::uuid, 'staging', 1, ${JSON.stringify({
      $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
      version: 1,
      id: 'staging',
      actors: {
        admin: {
          role: 'project-admin',
          credential: 'secret://testing/hub-admin',
          signIn: { loginRoute: '/api/auth/local', email: 'admin@hub.test' },
        },
        // orvio's prod owner (ISS-2413 c11): no sign-in route or account on the profile
        owner: { role: 'project-admin', credential: 'secret://testing/hub-owner' },
      },
      services: {},
      limits: [],
    })}::jsonb, ${w.ownerId}::uuid)`);
  await inOneEcosystem(orgId, [hubId, peerId]);
  ({ token, userId: hubMaster } = await supportMaster(hubId));
  peer = await supportMaster(peerId);
  stray = (await supportMaster(strayId)).token;
});

afterAll(async () => {
  await w.stop();
});

describe('BC-1: a write address lasts the hours its master sets, within the policy, once', () => {
  it('takes a member’s thread of the voiced room', async () => {
    const chat = w.chat as NonNullable<typeof w.chat>;
    thread = await chat.say(chat.alice, 'please check the hub report with the peer login');
    await expect
      .poll(
        async () =>
          (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${thread}`)).length,
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0);
  });

  it('refuses hours past the bound, without an address, or on an integration, by name', async () => {
    const overDefault = await ask({ hours: 25 });
    expect(refusalCodes(overDefault.body)).toEqual(['SUPPORT_SECRET_WRITE_HOURS_PAST_BOUND']);
    expect(said(overDefault.body)).toContain('at most 24 hours');
    const noAddress = await ask({ hours: 2, presign: false });
    expect(refusalCodes(noAddress.body)).toEqual(['SUPPORT_SECRET_HOURS_NEED_PRESIGN']);
    const integration = await ask({
      kind: 'integration',
      provider: 'github',
      profile: undefined,
      actor: undefined,
      presign: false,
      grant: peerSlug,
    });
    expect(refusalCodes(integration.body)).toEqual(['SUPPORT_SECRET_SLOT_NOT_GRANTABLE']);
  });

  it('mints the hours the policy allows, and the address takes one write', async () => {
    await rows(sql`UPDATE project_policies SET document = document || '{"secrets":{"writeMaxHours":48}}'::jsonb
      WHERE project_id = ${hubId}::uuid`);
    expect(said((await ask({ hours: 49 })).body)).toContain('at most 48 hours');
    const before = Date.now();
    const made = await ask({ hours: 48 });
    expect(made.status, said(made.body)).toBe(201);
    const body = made.body as {
      write: { url: string; expiresAt: string; minutes: number };
      says: string;
    };
    expect(body.write.minutes).toBe(48 * 60);
    const lasts = new Date(body.write.expiresAt).getTime() - before;
    expect(Math.abs(lasts - 48 * 3_600_000)).toBeLessThan(60_000);
    expect(body.says).toContain(`within ${48 * 60} minutes`);

    expect((await putUrl(body.write.url)).status).toBe(200);
    const again = await putUrl(body.write.url);
    const spent = (await again.json()) as Record<string, unknown>;
    expect([again.status, refusalCodes(spent)]).toEqual([409, ['SUPPORT_SECRET_WRITE_USED']]);
    expect(said(spent)).toContain('fresh address');
    expect(said(spent)).toContain('a grant to your own project');
    // the address knows the master and project that minted it, not who held it (ISS-2430 c3)
    const [row] = await audit('presigned');
    expect(row).toMatchObject({ actor: null, agency: null });
    expect(row?.detail).toMatchObject({
      mintedBy: hubId,
      mintedByMaster: hubMaster,
      for: null,
      writer: { known: false },
    });
    expect(JSON.stringify(row?.detail)).toContain(`it proves ${hubSlug} asked for it`);
  });

  it('refuses an expired address by name, saying how to ask again', async () => {
    const made = await ask({ hours: 1 });
    const { url } = (made.body as { write: { url: string } }).write;
    await rows(sql`UPDATE project_variables v SET requested = jsonb_set(requested, ARRAY['asks', (
        SELECT (i - 1)::text FROM jsonb_array_elements(v.requested->'asks') WITH ORDINALITY a(x, i)
         WHERE x->'write'->>'usedAt' IS NULL AND x->'write'->>'expiresAt' IS NOT NULL LIMIT 1),
        'write', 'expiresAt'], '"2000-01-01T00:00:00.000Z"')
      WHERE v.project_id = ${hubId}::uuid AND v.requested IS NOT NULL`);
    const late = await putUrl(url);
    const refused = (await late.json()) as Record<string, unknown>;
    expect([late.status, refusalCodes(refused)]).toEqual([409, ['SUPPORT_SECRET_WRITE_EXPIRED']]);
    expect(said(refused)).toContain('fresh address');
  });
});

describe('ISS-2413 c11: an actor with no sign-in is answered before any link', () => {
  it('names what the profile lacks and the call that adds it, with no link or address made', async () => {
    const out = await ask({ actor: 'owner', hours: 1 });
    expect(refusalCodes(out.body), said(out.body)).toEqual(['SUPPORT_SECRET_ACTOR_NO_SIGN_IN']);
    expect(said(out.body)).toContain('`signIn`');
    expect(said(out.body)).toContain('testing_profile.declare');
    expect(said(out.body)).not.toContain('secret-writes');
    const [held] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_variables WHERE key = 'secret://testing/hub-owner'`,
    );
    expect(held?.n).toBe(0);
  });

  it('takes the ask that collects the sign-in route and account beside the password', async () => {
    const fields = [
      { key: 'loginRoute', label: 'Sign-in address' },
      { key: 'email', label: 'Account' },
      { key: 'password', label: 'Password', secret: true },
    ];
    const out = await ask({ actor: 'owner', hours: 1, shape: { fields } });
    expect(out.status, said(out.body)).toBe(201);
  });
});

describe('BC-2..4: a grant to an ecosystem peer, written once by its master', () => {
  let writeAt = '';

  it('grants a peer alone, and lists it to that peer’s master alone', async () => {
    const notPeer = await ask({ presign: false, grant: straySlug });
    expect(refusalCodes(notPeer.body)).toEqual(['SUPPORT_SECRET_GRANT_NOT_A_PEER']);
    expect(said(notPeer.body)).toContain(peerSlug);

    const made = await ask({ presign: false, grant: peerSlug });
    expect(made.status, said(made.body)).toBe(201);
    const body = made.body as { grant: { project: string; writeAt: string }; write?: unknown };
    expect(body.write).toBeUndefined();
    expect(body.grant.project).toBe(peerSlug);
    writeAt = body.grant.writeAt;

    const listed = await grants(peerId, peer.token);
    expect(listed.status, said(listed.body)).toBe(200);
    const [granted] = (listed.body as { grants: { writeAt: string; slot: string }[] }).grants;
    expect(granted).toMatchObject({ writeAt, project: hubSlug });
    expect(granted?.slot).toContain('testing profile staging');
    expect(((await grants(strayId, stray)).body as { grants: unknown[] }).grants).toEqual([]);
    const person = await grants(peerId, w.owner);
    expect(refusalCodes(person.body)).toEqual(['SUPPORT_SECRET_NOT_A_MASTER']);
  });

  it('refuses an ungranted project, then takes the peer’s one write and refuses a second', async () => {
    const askId = writeAt.split('/').pop();
    const elsewhere = `PUT /api/projects/${strayId}/support/master-secret-grants/${askId}`;
    const ungranted = await putAt(elsewhere, stray);
    const notGranted = (await ungranted.json()) as Record<string, unknown>;
    expect([ungranted.status, refusalCodes(notGranted)]).toEqual([
      403,
      ['SUPPORT_SECRET_GRANT_NOT_GRANTED'],
    ]);
    expect(said(notGranted)).toContain('fresh grant');

    const put = await putAt(writeAt, peer.token);
    const wrote = (await put.json()) as Record<string, unknown>;
    expect(put.status, said(wrote)).toBe(200);
    expect(wrote).toMatchObject({ project: hubSlug });
    const second = await putAt(writeAt, peer.token);
    const used = (await second.json()) as Record<string, unknown>;
    expect([second.status, refusalCodes(used)]).toEqual([409, ['SUPPORT_SECRET_GRANT_USED']]);
    expect(said(used)).toContain('fresh grant');
    expect(said([wrote, used])).not.toContain(VALUE);
  });

  it('audits who wrote, from which project and when, and tells the thread, never the value', async () => {
    const [row] = await audit('granted');
    expect(row).toMatchObject({
      actor: peer.userId,
      agency: 'agent',
      detail: { via: 'granted', fromProject: peerId, fromSlug: peerSlug },
    });
    expect(Date.now() - new Date(String(row?.at)).getTime()).toBeLessThan(60_000);
    await expect
      .poll(
        async () =>
          (
            await rows<{ note: string }>(
              sql`SELECT input->>'note' AS note FROM support_actions WHERE external_id LIKE 'secret-filled:%'`,
            )
          ).some((r) => r.note.includes(`${peerSlug}, the project you granted`)),
        { timeout: 20_000 },
      )
      .toBe(true);
    const kept = await rows(sql`SELECT input::text, output::text FROM support_actions
      UNION ALL SELECT detail::text, key FROM project_variable_events`);
    expect(said([kept, await audit('granted'), await audit('presigned')])).not.toContain(VALUE);
  });
});
