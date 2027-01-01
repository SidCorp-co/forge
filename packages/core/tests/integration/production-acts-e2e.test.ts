// ISS-2418 c1, c2, c6: an agent's act on production goes through with no person's approval, and the
// record stands where the approval stood (who, which credential, which act on which resource, when),
// read by a person on the project's activity feed. What stays refused stays refused: malformed input
// by name, a secret value never in a record or an answer, and reach past a caller's grants.
// @direct-test-of packages/core/src/project-config/production-acts.ts
// @direct-test-of packages/core/src/activity/events.ts
// @direct-test-of packages/core/src/project-config/config-acts.ts
// @direct-test-of packages/core/src/project-config/variables-read.ts
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
  process.env.CORS_ORIGINS ??= 'http://localhost:3000';
});

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { productionActs } from '../../src/db/schema-production-acts.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { slotKeyOf } from '../../src/project-config/variables-store.js';
import { recordAsk } from '../../src/support/secret-asks.js';
import { type ApiResponse, api, patToken, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { writeNamedSecret } from '../helpers/named-secret.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const PLANTED = 'Planted-Prod-Owner-Value-2418';
const STORED = JSON.stringify({ username: 'owner@example.test', password: PLANTED });
const REF = 'secret://test/prod-owner';
const w = { projectId: '', orgId: '', ownerId: '', owner: '', box: '' };

const codeOf = (res: ApiResponse): string | undefined => {
  const b = res.body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
};
const said = (res: ApiResponse) => JSON.stringify(res.body);
const profileAt = (project: string, id: string) =>
  `/api/projects/${project}/testing-profiles/${id}`;
const profileBody = (id: string, actors: Record<string, string>) => ({
  baseRevision: null,
  document: {
    $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
    version: 1,
    id,
    actors: Object.fromEntries(
      Object.entries(actors).map(([a, credential]) => [
        a,
        // the route judge-login signs STORED's account in at (ISS-2413 c8)
        { role: 'project-member', credential, signIn: { loginRoute: '/api/auth/local' } },
      ]),
    ),
    services: {},
    limits: [],
  },
});

async function master() {
  const agent = await createTestUser({ kind: 'agent' });
  await db.execute(
    sql`UPDATE users SET display_name = 'orvio-master' WHERE id = ${agent.id}::uuid`,
  );
  await addProjectMember(w.projectId, agent.id, 'member');
  await ensureMasterSession({ deviceId: w.box, projectId: w.projectId, name: 'forge-master' });
  const minted = await mintPat({
    userId: agent.id,
    name: workspaceTokenNameFor(w.box, w.projectId),
    scopes: ['read', 'write'],
    permissions: ['*'],
    projectIds: [w.projectId],
    deviceId: w.box,
  });
  return { id: agent.id, token: minted.plaintext, tokenId: minted.row.id };
}

const actsOf = (projectId: string) =>
  db.select().from(productionActs).where(eq(productionActs.projectId, projectId));

beforeEach(async () => {
  await truncateAll();
  w.ownerId = (await createTestUser({ verified: true })).id;
  const project = await createTestProject(w.ownerId);
  w.projectId = project.id;
  [{ org_id: w.orgId } = { org_id: '' }] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await addProjectMember(w.projectId, w.ownerId, 'admin');
  w.owner = await userToken(w.ownerId);
  w.box = await createTestDevice(w.ownerId);
  await bindTestRunner(w.projectId, w.box);
  const env = { deploysFrom: 'main', deployment: { mode: 'external' } } as const;
  await seedProjectDocument(w.projectId, w.ownerId, {
    environments: {
      dev: { ...env, tier: 'dev', testing: 'dev' },
      production: { ...env, tier: 'production', testing: 'prod' },
    },
  });
});

describe('orvio’s case: a master signs in to production with no approval, and the act is recorded', () => {
  it('declares testing profile prod (actor owner) on production and stores its secret, each act recorded once', async () => {
    const m = await master();
    const profile = await api(m.token, 'PUT', profileAt(w.projectId, 'prod'), {
      ...profileBody('prod', { owner: REF }),
    });
    expect(profile.status, said(profile)).toBe(200);
    const secret = await writeNamedSecret(m.token, w.projectId, 'test', 'prod-owner', STORED);
    expect(secret.status, said(secret)).toBe(201);
    expect(said(secret)).not.toContain(PLANTED);

    const acts = await actsOf(w.projectId);
    expect(acts.map((a) => a.door).sort()).toEqual(
      expect.arrayContaining(['testing-profile.names-secret', 'testing-profile.write']),
    );
    for (const a of acts) {
      expect(a).toMatchObject({
        actorId: m.id,
        agency: 'agent',
        tokenId: m.tokenId,
        tier: 'production',
        act: 'configure',
      });
    }
    expect(acts.find((a) => a.door === 'testing-profile.write')?.resourceName).toBe('prod');
    // the secret's write is one act, though it passes both the variables rule and the secret rule
    const secretActs = acts.filter(
      (a) => a.detail.ref === REF && a.door !== 'testing-profile.names-secret',
    );
    expect(secretActs).toHaveLength(1);
    expect(JSON.stringify(acts)).not.toContain(PLANTED);
  });

  it('shows the act on the project’s activity feed to a person: who, which credential, which act, on what', async () => {
    const m = await master();
    const profile = await api(
      m.token,
      'PUT',
      profileAt(w.projectId, 'prod'),
      profileBody('prod', {}),
    );
    expect(profile.status, said(profile)).toBe(200);
    const feed = await api(w.owner, 'GET', `/api/orgs/${w.orgId}/activity/${w.projectId}/recent`);
    expect(feed.status, said(feed)).toBe(200);
    const items = (feed.body as { items: { kind: string; production?: unknown }[] }).items;
    expect(items.find((e) => e.kind === 'production_act')).toMatchObject({
      production: {
        actor: 'orvio-master',
        act: 'configure',
        door: 'testing-profile.write',
        resource: { kind: 'testing-profile', name: 'prod' },
        tokenId: m.tokenId,
      },
    });
  });

  it('records no person’s act and no act below production', async () => {
    const m = await master();
    const dev = await api(m.token, 'PUT', profileAt(w.projectId, 'dev'), profileBody('dev', {}));
    expect(dev.status, said(dev)).toBe(200);
    const person = await api(
      w.owner,
      'PUT',
      profileAt(w.projectId, 'prod'),
      profileBody('prod', {}),
    );
    expect(person.status, said(person)).toBe(200);
    expect(await actsOf(w.projectId)).toEqual([]);
  });
});

describe('c2 (1200’s judge): the acts that left no record now leave one', () => {
  it('records an agent admin’s change to production in the project document, its profile delete and its secret reveal', async () => {
    const admin = await createTestUser({ kind: 'agent' });
    await addProjectMember(w.projectId, admin.id, 'admin');
    const token = await patToken(admin.id, [w.projectId]);
    const m = await master();
    const made = await api(m.token, 'PUT', profileAt(w.projectId, 'prod'), profileBody('prod', {}));
    expect(made.status, said(made)).toBe(200);

    const held = await api(token, 'GET', `/api/projects/${w.projectId}/config`);
    const document = structuredClone(held.body.document) as {
      environments: Record<string, Record<string, unknown>>;
    };
    for (const env of Object.values(document.environments)) delete env.testing;
    const written = await api(token, 'PUT', `/api/projects/${w.projectId}/config`, {
      baseRevision: held.body.revision,
      document,
    });
    expect(written.status, said(written)).toBeLessThan(300);

    // unnamed by any environment, the profile reads as the strictest tier, so its delete is recorded
    const gone = await api(token, 'DELETE', profileAt(w.projectId, 'prod'));
    expect(gone.status, said(gone)).toBeLessThan(300);

    const stored = await api(token, 'POST', `/api/projects/${w.projectId}/variables`, {
      key: 'PAY_KEY',
      value: PLANTED,
      environment: 'production',
      secret: true,
      protected: false,
    });
    expect(stored.status, said(stored)).toBe(201);
    const vid = String((stored.body as { id?: string }).id);
    const revealed = await api(
      token,
      'POST',
      `/api/projects/${w.projectId}/variables/${vid}/reveal`,
    );
    expect(revealed.status, said(revealed)).toBe(200);

    const acts = await actsOf(w.projectId);
    const mine = acts.filter((a) => a.actorId === admin.id);
    expect(mine.find((a) => a.door === 'config.write')).toMatchObject({
      tier: 'production',
      resourceKind: 'environment',
      resourceName: 'production',
      detail: { change: 'changed' },
    });
    expect(mine.find((a) => a.door === 'testing-profile.delete')).toMatchObject({
      resourceKind: 'testing-profile',
      resourceName: 'prod',
    });
    expect(mine.find((a) => a.door === 'secret.reveal')).toMatchObject({
      act: 'read',
      resourceName: 'production',
      detail: { key: 'PAY_KEY' },
    });
    expect(JSON.stringify(acts)).not.toContain(PLANTED);
  });
});

describe('c3: a testing credential’s write URL is any agent’s of the project, and recorded', () => {
  it('mints it for an agent member, records the act on production, and refuses an agent outside', async () => {
    const m = await master();
    const put = await api(
      w.owner,
      'PUT',
      profileAt(w.projectId, 'prod'),
      profileBody('prod', { owner: REF }),
    );
    expect(put.status, said(put)).toBe(200);
    const id = randomUUID();
    await recordAsk(
      {
        id,
        projectId: w.projectId,
        roomId: randomUUID(),
        thread: 'orvio-thread',
        kind: 'testing',
        slot: { profile: 'prod', actor: 'owner', ref: REF },
        slotKey: slotKeyOf({ projectId: w.projectId, key: REF, environment: null }),
        link: 'http://localhost:3000/secrets',
        why: 'the owner account the judge signs in as on production',
        shape: null,
        example: null,
        askedFor: null,
      },
      false,
    );
    const at = `/api/projects/${w.projectId}/support/secrets/requests/${id}/write-url`;
    const minted = await api(m.token, 'POST', at);
    expect(minted.status, said(minted)).toBe(201);
    expect(minted.body).toMatchObject({ method: 'PUT' });
    const token = String(minted.body.url).split('/').pop() ?? '';
    expect(token.length).toBeGreaterThan(20);
    for (const [field, value] of Object.entries(minted.body)) {
      if (field !== 'url') expect(JSON.stringify(value), field).not.toContain(token);
    }
    const [act] = await actsOf(w.projectId);
    expect(act).toMatchObject({
      door: 'secret.write-url',
      resourceKind: 'secret',
      resourceName: REF,
      tier: 'production',
      actorId: m.id,
      tokenId: m.tokenId,
    });
    const stranger = await createTestUser({ kind: 'agent' });
    const elsewhere = await createTestProject(stranger.id);
    const outside = await api(await patToken(stranger.id, [elsewhere.id]), 'POST', at);
    expect(outside.status, said(outside)).toBeGreaterThanOrEqual(403);
    expect(said(outside)).not.toContain('"url"');
  });
});

describe('c6: what stays refused stays refused', () => {
  it('refuses a malformed profile and a malformed secret path by name, recording nothing', async () => {
    const m = await master();
    const bad = await api(m.token, 'PUT', profileAt(w.projectId, 'prod'), {
      baseRevision: null,
      document: { id: 'prod', actors: 'owner' },
    });
    expect(bad.status, said(bad)).toBeGreaterThanOrEqual(400);
    expect(bad.status, said(bad)).toBeLessThan(500);
    expect(codeOf(bad), said(bad)).toBeTruthy();
    const path = await api(m.token, 'POST', `/api/projects/${w.projectId}/variables`, {
      key: 'secret://Test/Prod Owner',
      value: PLANTED,
      secret: true,
    });
    expect(path.status, said(path)).toBe(400);
    expect(codeOf(path), said(path)).toBeTruthy();
    expect(said(path)).not.toContain(PLANTED);
    expect(await actsOf(w.projectId)).toEqual([]);
  });

  it('reaches no project and no org past the caller’s grants, and records nothing there', async () => {
    const m = await master();
    const sibling = await createTestProject(w.ownerId, { orgId: w.orgId });
    const across = await api(
      m.token,
      'PUT',
      profileAt(sibling.id, 'prod'),
      profileBody('prod', {}),
    );
    expect(across.status, said(across)).toBeGreaterThanOrEqual(403);
    const stranger = await createTestUser({ kind: 'agent' });
    const elsewhere = await createTestProject(stranger.id);
    await addProjectMember(elsewhere.id, stranger.id, 'admin');
    const token = await patToken(stranger.id, [elsewhere.id]);
    const otherOrg = await api(
      token,
      'PUT',
      profileAt(w.projectId, 'prod'),
      profileBody('prod', {}),
    );
    expect(otherOrg.status, said(otherOrg)).toBeGreaterThanOrEqual(403);
    const secret = await writeNamedSecret(token, w.projectId, 'test', 'prod-owner', STORED);
    expect(secret.status, said(secret)).toBeGreaterThanOrEqual(403);
    expect(said(secret)).not.toContain(PLANTED);
    const feed = await api(token, 'GET', `/api/orgs/${w.orgId}/activity/${w.projectId}/recent`);
    expect(feed.status, said(feed)).toBeGreaterThanOrEqual(403);
    expect(await actsOf(w.projectId)).toEqual([]);
    expect(await actsOf(sibling.id)).toEqual([]);
  });
});
