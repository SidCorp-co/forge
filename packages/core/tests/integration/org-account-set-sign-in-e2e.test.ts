// ISS-2413 c9: a stand-in sign-in answers as Galewshot's (200 `{"to":"/app"}` and a cookie), never a real app
/**
 * @direct-test-of packages/core/src/project-config/shared-sign-in.ts
 * @direct-test-of packages/core/src/project-config/secret-write.ts
 * @direct-test-of packages/core/src/project-config/org-secrets.ts
 * @direct-test-of packages/core/src/project-config/config-acts.ts
 * @direct-test-of packages/core/src/project-config/sign-in-standing.ts
 * @direct-test-of packages/core/src/project-config/org-secrets-store.ts
 */

import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sweepUncheckedSharedSignIns } from '../../src/project-config/index.js';
import { api, userToken } from '../helpers/api.js';
import {
  everythingKept,
  log,
  ok,
  seedOrgSecretWorld,
  world,
} from '../helpers/org-secrets-world.js';

const SET = 'free-plan';
const REF = `secret://test/${SET}`;
const APP = 'https://app.acme.test';
const SIGN_IN = `${APP}/api/auth/login`;
const EMAIL = 'free-plan@acme.test';
const SIGNS_IN = 'free-Pa55-Wq7rT2mK9x';
const DRIFTED = 'free-Drifted-Hn4vB8cL';
const account = (password: string) =>
  JSON.stringify({ email: EMAIL, password, loginRoute: 'POST /api/auth/login' });

let seen: { url: string; body: Record<string, unknown> }[] = [];

const storeSet = (value: string) =>
  api(world.orgAdmin, 'PUT', `/api/orgs/${world.orgId}/secrets/test/${SET}`, { value });
const declareSet = (projectId: string) =>
  api(world.projectAdmin, 'PUT', `/api/projects/${projectId}/org-secrets/test/${SET}`);

async function writeProfile(projectId: string) {
  return ok(
    api(await userToken(world.ownerId), 'PUT', `/api/projects/${projectId}/testing-profiles/qa`, {
      baseRevision: null,
      document: {
        $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
        version: 1,
        id: 'qa',
        actors: { freePlan: { role: 'project-member', credential: REF } },
        services: {},
        limits: [],
      },
    }),
  );
}

async function attachToProduction(projectId: string) {
  const owner = await userToken(world.ownerId);
  const held = await ok<{ revision: number; document: { environments: Record<string, object> } }>(
    api(owner, 'GET', `/api/projects/${projectId}/config`),
  );
  const production = { ...held.document.environments.production, url: APP, testing: 'qa' };
  return ok(
    api(owner, 'PUT', `/api/projects/${projectId}/config`, {
      baseRevision: held.revision,
      document: {
        ...held.document,
        environments: { ...held.document.environments, production },
      },
    }),
  );
}

interface Standing {
  usable: boolean | null;
  says: string;
  checks: { answer: string; status?: number | null; code?: string | null }[];
}

const standing = async (projectId: string) =>
  (
    await ok<{ signIn: { actors: Record<string, Standing> } }>(
      api(world.projectAdmin, 'GET', `/api/projects/${projectId}/testing-profiles/qa`),
    )
  ).signIn.actors.freePlan as Standing;

beforeEach(async () => {
  await seedOrgSecretWorld();
  seen = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(APP)) return real(input, init);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    seen.push({ url, body });
    if (url === SIGN_IN && body.email === EMAIL && body.password === SIGNS_IN) {
      return Response.json(
        { to: '/app' },
        { headers: { 'set-cookie': 'session=free-plan-session; Path=/; HttpOnly' } },
      );
    }
    return Response.json(
      { error: { code: 'INVALID_CREDENTIALS', message: 'invalid credentials' } },
      { status: 401 },
    );
  });
});

afterEach(() => vi.restoreAllMocks());

describe('an org account set declared by a project reaches usable:true (ISS-2413 c9)', () => {
  it('declared, then named by a profile attached to production: it signs in and reads usable', async () => {
    await ok(storeSet(account(SIGNS_IN)));
    const declared = await ok<{ signIn: unknown[] }>(declareSet(world.a));
    await writeProfile(world.a);
    await attachToProduction(world.a);

    const after = await standing(world.a);
    expect(after, after.says).toMatchObject({ usable: true });
    expect(declared.signIn).toEqual([]);
    expect(after.checks).toEqual([expect.objectContaining({ answer: 'signs-in', status: 200 })]);
    expect(seen.at(-1)).toEqual({ url: SIGN_IN, body: { email: EMAIL, password: SIGNS_IN } });
    expect(await everythingKept()).not.toContain(SIGNS_IN);
    expect(log.lines.join('\n')).not.toContain(SIGNS_IN);
  });

  it('an org write that does not sign in reads the refusal by name on each declaring project, and one that does clears it', async () => {
    await ok(storeSet(account(SIGNS_IN)));
    await ok(declareSet(world.a));
    await writeProfile(world.a);
    await attachToProduction(world.a);

    const written = await ok<{ signIn: { projectId: string; answer: string; code: string }[] }>(
      storeSet(account(DRIFTED)),
    );
    const refused = await standing(world.a);
    expect(refused).toMatchObject({ usable: false });
    expect(refused.checks).toEqual([
      expect.objectContaining({ answer: 'refused', status: 401, code: 'INVALID_CREDENTIALS' }),
    ]);
    expect(refused.says).toContain('answered 401 INVALID_CREDENTIALS');
    expect(refused.says).not.toMatch(/write the value again/i);
    expect(refused.says).toContain('An org admin writes the set again');
    expect(written.signIn).toEqual([
      expect.objectContaining({
        projectId: world.a,
        answer: 'refused',
        code: 'INVALID_CREDENTIALS',
      }),
    ]);

    await ok(storeSet(account(SIGNS_IN)));
    expect(await standing(world.a)).toMatchObject({ usable: true });
    expect(await everythingKept()).not.toContain(DRIFTED);
  });

  it('a profile naming the set before it is declared is checked by the declaration, and a set with no check is told to declare it again, never to write it', async () => {
    await ok(storeSet(account(SIGNS_IN)));
    await writeProfile(world.b);
    await attachToProduction(world.b);
    await ok(declareSet(world.b));
    expect(await standing(world.b)).toMatchObject({ usable: true });

    await db.execute(
      sql`DELETE FROM project_variable_events WHERE project_id = ${world.b} AND act = 'delivered'`,
    );
    const owed = await standing(world.b);
    expect(owed.usable).toBeNull();
    expect(owed.says).not.toContain('write it again');
    expect(owed.says).toContain(
      `declare it again at PUT /api/projects/${world.b}/org-secrets/test/${SET}`,
    );
    const again = await ok<{ signIn: { answer: string }[] }>(declareSet(world.b));
    expect(again.signIn).toEqual([expect.objectContaining({ answer: 'signs-in' })]);
    expect(await standing(world.b)).toMatchObject({ usable: true });
  });

  it('c10: a profile declared before the check existed reads usable:null until the boot sweep, which checks it with no write, once', async () => {
    await ok(storeSet(account(SIGNS_IN)));
    await ok(declareSet(world.a));
    await writeProfile(world.a);
    await attachToProduction(world.a);
    await db.execute(
      sql`DELETE FROM project_variable_events WHERE project_id = ${world.a} AND act = 'delivered'`,
    );
    expect((await standing(world.a)).usable).toBeNull();
    const writes = async () =>
      db.execute(sql`SELECT 1 FROM project_variable_events WHERE act IN ('created', 'updated')`);
    const before = (await writes()).length;
    seen = [];

    expect(await sweepUncheckedSharedSignIns()).toEqual({ projects: 1, checked: 1 });
    const after = await standing(world.a);
    expect(after, after.says).toMatchObject({ usable: true });
    expect(seen).toEqual([{ url: SIGN_IN, body: { email: EMAIL, password: SIGNS_IN } }]);
    expect((await writes()).length).toBe(before);

    expect(await sweepUncheckedSharedSignIns()).toEqual({ projects: 0, checked: 0 });
    expect(seen).toHaveLength(1);
    expect(log.lines.join('\n')).not.toContain(SIGNS_IN);
  });

  it('c10: the sweep reads a pre-check set that does not sign in as refused by name', async () => {
    await ok(storeSet(account(DRIFTED)));
    await ok(declareSet(world.b));
    await writeProfile(world.b);
    await attachToProduction(world.b);
    await db.execute(
      sql`DELETE FROM project_variable_events WHERE project_id = ${world.b} AND act = 'delivered'`,
    );
    await sweepUncheckedSharedSignIns();
    const refused = await standing(world.b);
    expect(refused).toMatchObject({ usable: false });
    expect(refused.says).toContain('answered 401 INVALID_CREDENTIALS');
    expect(await everythingKept()).not.toContain(DRIFTED);
  });
});
