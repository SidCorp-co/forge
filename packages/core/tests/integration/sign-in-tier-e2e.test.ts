// ISS-2321 c7, c8, c14 (ISS-2095 c9), ISS-2418: a sign-in secret and a testing profile take the tier of the environments signing in through them; the starting policy opens every tier, and a project's own policy may hold one for a person.
// @direct-test-of packages/core/src/project-config/sign-in-tier.ts
// @direct-test-of packages/core/src/project-config/profile-writer.ts
// @direct-test-of packages/core/src/project-config/secret-writer.ts
// @direct-test-of packages/core/src/project-config/variables-named-secret.ts
// @direct-test-of packages/core/src/project-config/variables-merge.ts
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { projectVariableEvents } from '../../src/db/schema-project-variables.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { readTestingProfile } from '../../src/project-config/service.js';
import { type ApiResponse, api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { mergeNamedSecret, writeNamedSecret } from '../helpers/named-secret.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const PLANTED = 'Planted-Sign-In-Value-2321';
const STORED = JSON.stringify({ username: 'judge@example.test', password: PLANTED });
const FIELDS = { loginRoute: '/api/auth/local', tokenPath: '/jwt' };
/** A project policy holding staging and production configuring for a person. */
const HELD = {
  allows: { staging: { configure: 'approval' }, production: { configure: 'approval' } },
};
const w = { projectId: '', ownerId: '', owner: '', box: '' };

const codeOf = (res: ApiResponse): string | undefined => {
  const b = res.body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
};
const said = (res: ApiResponse) => JSON.stringify(res.body);
const profileAt = (id: string) => `/api/projects/${w.projectId}/testing-profiles/${id}`;

const profileBody = (id: string, actors: Record<string, string>, baseRevision: number | null) => ({
  baseRevision,
  document: {
    $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
    version: 1,
    id,
    actors: Object.fromEntries(
      Object.entries(actors).map(([a, credential]) => [
        a,
        // the route judge-login signs STORED's account in at (ISS-2413 c8), which FIELDS then names
        { role: 'project-member', credential, signIn: { loginRoute: '/api/auth/local' } },
      ]),
    ),
    services: {},
    limits: [],
  },
});

async function revisionOf(id: string): Promise<number | null> {
  return (await readTestingProfile(w.projectId, id))?.revision ?? null;
}

async function masterOf(role: 'member' | 'admin') {
  const agent = await createTestUser({ kind: 'agent' });
  await addProjectMember(w.projectId, agent.id, role);
  await ensureMasterSession({ deviceId: w.box, projectId: w.projectId, name: 'forge-master' });
  const token = (
    await mintPat({
      userId: agent.id,
      name: workspaceTokenNameFor(w.box, w.projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [w.projectId],
      deviceId: w.box,
    })
  ).plaintext;
  return { id: agent.id, token };
}

const actorOf = (name: string) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

async function ownerWrites(ref: string, profile?: string) {
  const [, , scope, name] = ref.split('/');
  const put = await writeNamedSecret(w.owner, w.projectId, scope as string, name as string, STORED);
  expect(put.status, said(put)).toBe(201);
  if (!profile) return;
  const held = await readTestingProfile(w.projectId, profile);
  const actors = Object.fromEntries(
    Object.entries(held?.document.actors ?? {}).map(([a, v]) => [a, v.credential]),
  );
  const written = await api(
    w.owner,
    'PUT',
    profileAt(profile),
    profileBody(profile, { ...actors, [actorOf(name as string)]: ref }, held?.revision ?? null),
  );
  expect(written.status, said(written)).toBe(200);
}

beforeEach(async () => {
  await truncateAll();
  w.ownerId = (await createTestUser({ verified: true })).id;
  w.projectId = (await createTestProject(w.ownerId)).id;
  await addProjectMember(w.projectId, w.ownerId, 'admin');
  w.owner = await userToken(w.ownerId);
  w.box = await createTestDevice(w.ownerId);
  await bindTestRunner(w.projectId, w.box);
  const env = { deploysFrom: 'main', deployment: { mode: 'external' } } as const;
  await seedProjectDocument(w.projectId, w.ownerId, {
    environments: {
      dev: { ...env, tier: 'dev', testing: 'dev' },
      stg: { ...env, tier: 'staging', testing: 'stg' },
      prod: { ...env, tier: 'production', testing: 'live' },
    },
  });
  for (const id of ['dev', 'stg', 'live']) {
    const put = await api(w.owner, 'PUT', profileAt(id), profileBody(id, {}, null));
    expect(put.status, said(put)).toBe(200);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a sign-in secret takes the tier of the environments using its profile (c7, c8)', () => {
  it('lets an admin-holding master set sign-in fields on every tier under the starting policy', async () => {
    const master = await masterOf('admin');
    await ownerWrites('secret://test/dev-admin', 'dev');
    await ownerWrites('secret://test/stg-admin', 'stg');
    await ownerWrites('secret://test/prod-admin', 'live');
    await ownerWrites('secret://test/loose');
    for (const name of ['dev-admin', 'stg-admin', 'prod-admin', 'loose']) {
      const res = await mergeNamedSecret(master.token, w.projectId, 'test', name, { set: FIELDS });
      expect(res.status, `${name}: ${said(res)}`).toBe(200);
    }
  });

  it('holds a sign-in for a person where the project chooses approval, until its policy opens it', async () => {
    const master = await masterOf('admin');
    await ownerWrites('secret://test/dev-admin', 'dev');
    await ownerWrites('secret://test/stg-admin', 'stg');
    await ownerWrites('secret://test/prod-admin', 'live');
    await ownerWrites('secret://test/loose');
    const held = await setTierPolicy(w.owner, w.projectId, HELD);
    expect(held.status, said(held)).toBeLessThan(300);
    const dev = await mergeNamedSecret(master.token, w.projectId, 'test', 'dev-admin', {
      set: FIELDS,
    });
    expect(dev.status, said(dev)).toBe(200);

    const stg = await mergeNamedSecret(master.token, w.projectId, 'test', 'stg-admin', {
      set: FIELDS,
    });
    expect(stg.status, said(stg)).toBe(403);
    expect(codeOf(stg)).toBe('TIER_ACT_EXCEEDS');
    expect(said(stg)).toContain('`stg` (staging');
    expect(said(stg)).toContain('It is staging tier');
    expect(said(stg)).toContain('support/tier-approvals');
    expect(said(stg)).toContain('never send them to a page');
    expect(said(stg)).toContain('a person');
    expect(said(stg)).not.toContain('production');

    const prod = await mergeNamedSecret(master.token, w.projectId, 'test', 'prod-admin', {
      set: FIELDS,
    });
    expect(prod.status, said(prod)).toBe(403);
    expect(said(prod)).toContain('`prod` (production');
    const loose = await mergeNamedSecret(master.token, w.projectId, 'test', 'loose', {
      set: FIELDS,
    });
    expect(loose.status, said(loose)).toBe(403);
    expect(said(loose)).toContain("no environment's testing profile names it");

    const opened = await setTierPolicy(w.owner, w.projectId, {
      allows: { production: { configure: 'approval' } },
    });
    expect(opened.status, said(opened)).toBeLessThan(300);
    const after = await mergeNamedSecret(master.token, w.projectId, 'test', 'stg-admin', {
      set: FIELDS,
    });
    expect(after.status, said(after)).toBe(200);
  });
});

describe('the master sets up a test sign-in on its own project without project.admin (c14, ISS-2095 c9)', () => {
  it('names a new secret in the dev profile, then stores it, each audited as an agent’s', async () => {
    const master = await masterOf('member');
    const profile = await api(
      master.token,
      'PUT',
      profileAt('dev'),
      profileBody('dev', { judge: 'secret://test/new-judge' }, await revisionOf('dev')),
    );
    expect(profile.status, said(profile)).toBe(200);
    const put = await writeNamedSecret(master.token, w.projectId, 'test', 'new-judge', STORED);
    expect(put.status, said(put)).toBe(201);
    expect(said(put)).not.toContain(PLANTED);
    const rows = await db
      .select()
      .from(projectVariableEvents)
      .where(
        and(
          eq(projectVariableEvents.projectId, w.projectId),
          eq(projectVariableEvents.key, 'secret://test/new-judge'),
        ),
      );
    expect(rows.map((r) => [r.act, r.agency, r.actorId])).toEqual([
      ['created', 'agent', master.id],
    ]);
    expect(JSON.stringify(rows)).not.toContain(PLANTED);
  });

  it('stores a new secret on any tier under the starting policy, and none the project holds for a person', async () => {
    const master = await masterOf('member');
    await ownerWrites('secret://test/stg-held', 'stg');
    const stgProfile = await readTestingProfile(w.projectId, 'stg');
    const named = await api(w.owner, 'PUT', profileAt('stg'), {
      ...profileBody(
        'stg',
        {
          stgHeld: 'secret://test/stg-held',
          next: 'secret://test/stg-next',
          later: 'secret://test/stg-later',
        },
        stgProfile?.revision ?? null,
      ),
    });
    expect(named.status, said(named)).toBe(200);
    const loose = await writeNamedSecret(master.token, w.projectId, 'test', 'loose', STORED);
    expect(loose.status, said(loose)).toBe(201);
    const next = await writeNamedSecret(master.token, w.projectId, 'test', 'stg-next', STORED);
    expect(next.status, said(next)).toBe(201);

    const held = await setTierPolicy(w.owner, w.projectId, HELD);
    expect(held.status, said(held)).toBeLessThan(300);
    const looseHeld = await writeNamedSecret(
      master.token,
      w.projectId,
      'test',
      'loose-held',
      STORED,
    );
    expect(looseHeld.status, said(looseHeld)).toBe(403);
    expect(said(looseHeld)).toContain("no environment's testing profile names it");
    expect(said(looseHeld)).toContain('testing-profiles/<profile>');
    const later = await writeNamedSecret(master.token, w.projectId, 'test', 'stg-later', STORED);
    expect(later.status, said(later)).toBe(403);
    expect(said(later)).toContain('`stg` (staging');
    const rows = await db
      .select()
      .from(projectVariableEvents)
      .where(eq(projectVariableEvents.projectId, w.projectId));
    expect(rows.map((r) => r.key)).not.toContain('secret://test/loose-held');
    expect(rows.map((r) => r.key)).not.toContain('secret://test/stg-later');
  });

  it('refuses a change of a stored value and another project’s secret, by name, storing nothing (ISS-2095 c63, c9)', async () => {
    const master = await masterOf('member');
    await ownerWrites('secret://test/dev-held', 'dev');
    const changed = await writeNamedSecret(
      master.token,
      w.projectId,
      'test',
      'dev-held',
      JSON.stringify({ username: 'judge@example.test', password: `${PLANTED}-next` }),
    );
    expect(changed.status, said(changed)).toBe(403);
    expect(said(changed)).toContain('already stored');
    expect(said(changed)).toContain('project.admin');
    const other = (await createTestProject(w.ownerId)).id;
    const elsewhere = await writeNamedSecret(master.token, other, 'test', 'dev-held', STORED);
    expect(elsewhere.status, said(elsewhere)).toBe(403);
    expect(codeOf(elsewhere)).toBe('PAT_PROJECT_OUTSIDE_FENCE');
    const rows = await db
      .select()
      .from(projectVariableEvents)
      .where(eq(projectVariableEvents.key, 'secret://test/dev-held'));
    expect(rows.map((r) => [r.projectId, r.agency])).toEqual([[w.projectId, 'human']]);
  });

  it('writes a profile on any tier under the starting policy, and none serving a tier the project holds for a person', async () => {
    const master = await masterOf('member');
    await ownerWrites('secret://test/prod-admin', 'live');
    await ownerWrites('secret://test/stg-judge');
    const open = await api(
      master.token,
      'PUT',
      profileAt('stg'),
      profileBody('stg', { judge: 'secret://test/stg-judge' }, await revisionOf('stg')),
    );
    expect(open.status, said(open)).toBe(200);

    const held = await setTierPolicy(w.owner, w.projectId, HELD);
    expect(held.status, said(held)).toBeLessThan(300);
    const cases: [string, Record<string, string>, string][] = [
      [
        'stg',
        { judge: 'secret://test/stg-judge', admin: 'secret://test/stg-admin' },
        '`stg` (staging',
      ],
      ['orphan', { judge: 'secret://test/stg-judge' }, 'no environment of this project names it'],
      ['dev', { admin: 'secret://test/prod-admin' }, '`prod` (production'],
    ];
    for (const [id, actors, says] of cases) {
      const before = await readTestingProfile(w.projectId, id);
      const res = await api(
        master.token,
        'PUT',
        profileAt(id),
        profileBody(id, actors, before?.revision ?? null),
      );
      expect(res.status, said(res)).toBe(403);
      expect(codeOf(res)).toBe('TIER_ACT_EXCEEDS');
      expect(said(res)).toContain(says);
      expect(said(res)).toContain(`PUT /api/projects/${w.projectId}/testing-profiles/${id}`);
      expect((await readTestingProfile(w.projectId, id))?.revision).toBe(before?.revision);
    }
  });

  it('refuses an agent that is not the placed master, naming the admins', async () => {
    const agent = await createTestUser({ kind: 'agent' });
    await addProjectMember(w.projectId, agent.id, 'member');
    const token = await userToken(agent.id);
    const res = await api(
      token,
      'PUT',
      profileAt('dev'),
      profileBody('dev', {}, await revisionOf('dev')),
    );
    expect(res.status, said(res)).toBe(403);
    expect(said(res)).toContain('project.admin');
    const put = await writeNamedSecret(token, w.projectId, 'test', 'x', PLANTED);
    expect(put.status, said(put)).toBe(403);
    expect(said(put)).toContain('project.admin');
  });
});
