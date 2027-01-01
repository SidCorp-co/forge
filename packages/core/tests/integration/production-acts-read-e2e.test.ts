// ISS-2418 c2, the live judge's case: a production act stays findable by a person however much the
// project records after it, with who, the credential's name and the door in plain words.
// @direct-test-of packages/core/src/activity/production-acts.ts
// @direct-test-of packages/core/src/activity/routes.ts
// @direct-test-of packages/core/src/activity/events.ts
import { randomUUID } from 'node:crypto';
import type { OrgActivityRecent, ProductionActsPage } from '@forge/contracts/org-activity';
import { sql } from 'drizzle-orm';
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
import { seedProjectDocument } from '../helpers/release-world.js';

const w = { projectId: '', orgId: '', ownerId: '', owner: '', box: '', session: '' };
const said = (res: ApiResponse) => JSON.stringify(res.body);
const actsAt = (query = '') =>
  `/api/orgs/${w.orgId}/activity/${w.projectId}/production-acts${query}`;
const profileBody = (id: string) => ({
  baseRevision: null,
  document: {
    $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
    version: 1,
    id,
    actors: {},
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
  w.session = (
    await ensureMasterSession({ deviceId: w.box, projectId: w.projectId, name: 'forge-master' })
  ).sessionId;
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

async function newerPasses(n: number) {
  await db.execute(sql`
    INSERT INTO master_passes (project_id, master_session_id, verb, started_at, ended_at)
    SELECT ${w.projectId}::uuid, ${w.session}::uuid, 'dispatch',
           now() + (g || ' seconds')::interval, now() + (g || ' seconds')::interval + interval '1 second'
      FROM generate_series(1, ${n}) g`);
}

async function plantActs(n: number, actorId: string) {
  const at = new Date();
  await db.insert(productionActs).values(
    Array.from({ length: n }, (_, i) => ({
      projectId: w.projectId,
      at: i % 2 === 0 ? at : new Date(at.getTime() - i * 1000),
      actorId,
      agency: 'agent',
      act: 'configure' as const,
      door: i === 0 ? 'secret.write' : 'variables: adding a variable',
      resourceKind: i === 0 ? 'secret' : 'environment',
      resourceName: i === 0 ? 'secret://test/prod-owner' : 'production',
      tier: 'production' as const,
    })),
  );
}

beforeEach(async () => {
  await truncateAll();
  w.ownerId = (await createTestUser({ verified: true })).id;
  w.projectId = (await createTestProject(w.ownerId)).id;
  [{ org_id: w.orgId } = { org_id: '' }] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await addProjectMember(w.projectId, w.ownerId, 'admin');
  w.owner = await userToken(w.ownerId);
  w.box = await createTestDevice(w.ownerId, { name: 'sid-xeon-1' });
  await bindTestRunner(w.projectId, w.box);
  const env = { deploysFrom: 'main', deployment: { mode: 'external' } } as const;
  await seedProjectDocument(w.projectId, w.ownerId, {
    environments: {
      dev: { ...env, tier: 'dev', testing: 'dev' },
      production: { ...env, tier: 'production', testing: 'prod' },
    },
  });
});

describe('the judge’s case: a production act pushed out of Recent is still found', () => {
  it('finds the act after a dozen newer passes, by the door, the resource and the actor', async () => {
    const m = await master();
    const put = await api(
      m.token,
      'PUT',
      `/api/projects/${w.projectId}/testing-profiles/prod`,
      profileBody('prod'),
    );
    expect(put.status, said(put)).toBe(200);

    const first = await api(w.owner, 'GET', `/api/orgs/${w.orgId}/activity/${w.projectId}/recent`);
    const fresh = (first.body as unknown as OrgActivityRecent).items.find(
      (e) => e.kind === 'production_act',
    );
    expect(fresh?.production).toMatchObject({
      doorLabel: 'Testing profile changed',
      credentialLabel: 'Checkout token · sid-xeon-1',
      tokenId: m.tokenId,
    });

    await newerPasses(12);
    const recent = await api(w.owner, 'GET', `/api/orgs/${w.orgId}/activity/${w.projectId}/recent`);
    expect((recent.body as unknown as OrgActivityRecent).items.map((e) => e.kind)).not.toContain(
      'production_act',
    );

    const all = await api(w.owner, 'GET', actsAt());
    expect(all.status, said(all)).toBe(200);
    const page = all.body as unknown as ProductionActsPage;
    expect(page.total).toBe(1);
    expect(page.next).toBeNull();
    expect(page.items[0]).toMatchObject({
      actor: 'orvio-master',
      actorId: m.id,
      agency: 'agent',
      act: 'configure',
      door: 'testing-profile.write',
      doorLabel: 'Testing profile changed',
      resource: { kind: 'testing-profile', name: 'prod' },
      credential: { id: m.tokenId, label: 'Checkout token · sid-xeon-1' },
    });
    expect(said(all)).not.toContain(w.box);
    expect(page.facets.doors).toEqual([
      { value: 'testing-profile.write', label: 'Testing profile changed', n: 1 },
    ]);
    expect(page.facets.actors).toEqual([{ value: m.id, label: 'orvio-master', n: 1 }]);

    for (const q of [
      '?door=testing-profile.write',
      '?resource=prod',
      '?resource=testing-profile',
      `?actor=${m.id}`,
    ]) {
      const hit = await api(w.owner, 'GET', actsAt(q));
      expect((hit.body as unknown as ProductionActsPage).total, q).toBe(1);
    }
    for (const q of ['?door=secret.write', '?resource=staging', `?actor=${randomUUID()}`]) {
      const miss = await api(w.owner, 'GET', actsAt(q));
      expect(miss.status, said(miss)).toBe(200);
      expect((miss.body as unknown as ProductionActsPage).items, q).toEqual([]);
    }
  });
});

describe('paging and refusals', () => {
  it('pages newest first through acts that share a time, each act once', async () => {
    const actor = await createTestUser({ kind: 'agent', email: 'night-runner@example.test' });
    await plantActs(7, actor.id);
    const seen: string[] = [];
    let before: string | null = null;
    for (let i = 0; i < 5 && (i === 0 || before); i++) {
      const res = await api(
        w.owner,
        'GET',
        actsAt(`?limit=3${before ? `&before=${encodeURIComponent(before)}` : ''}`),
      );
      expect(res.status, said(res)).toBe(200);
      const page = res.body as unknown as ProductionActsPage;
      expect(page.total).toBe(7);
      seen.push(...page.items.map((a) => a.id));
      before = page.next;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    const whole = (await api(w.owner, 'GET', actsAt('?limit=200')))
      .body as unknown as ProductionActsPage;
    expect(whole.items.map((a) => a.id)).toEqual(seen);
    expect(whole.items.map((a) => a.at)).toEqual(
      [...whole.items.map((a) => a.at)].sort().reverse(),
    );
    expect(whole.items.find((a) => a.door === 'secret.write')).toMatchObject({
      doorLabel: 'Secret stored',
      actor: 'night-runner',
      credential: null,
    });
    expect(whole.facets.doors.map((d) => d.label).sort()).toEqual([
      'Secret stored',
      'Variable added',
    ]);
  });

  it('refuses a bad cursor, a page past 200 and an unknown key by name, and a stranger finds nothing', async () => {
    for (const q of ['?before=yesterday', '?limit=500', '?since=1', '?actor=orvio']) {
      const res = await api(w.owner, 'GET', actsAt(q));
      expect(res.status, `${q} ${said(res)}`).toBe(400);
    }
    const stranger = await createTestUser({ kind: 'agent' });
    const elsewhere = await createTestProject(stranger.id);
    const outside = await api(await patToken(stranger.id, [elsewhere.id]), 'GET', actsAt());
    expect(outside.status, said(outside)).toBeGreaterThanOrEqual(403);
    expect(said(outside)).not.toContain('"items"');
  });
});
