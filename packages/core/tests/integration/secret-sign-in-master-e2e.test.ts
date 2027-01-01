/**
 * A project's master sets a test account's sign-in on its own secret, never its value (ISS-2095 c63, FB-1818).
 *
 * @direct-test-of packages/core/src/project-config/secret-merger.ts
 * @direct-test-of packages/core/src/project-config/variables-merge.ts
 * @direct-test-of packages/core/src/project-config/variables-named-secret.ts
 * @direct-test-of packages/core/src/project-config/actor-sign-in.ts
 */

import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { productionActs } from '../../src/db/schema-production-acts.js';
import { projectVariableEvents } from '../../src/db/schema-project-variables.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { readProjectSecrets } from '../../src/project-config/secret-read.js';
import { drizzleConfigStore } from '../../src/project-config/store.js';
import { namedSecretRow } from '../../src/project-config/variables-store.js';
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

const ORIGIN = 'https://stg.sidpeak.example.test';
const SIGN_IN = `${ORIGIN}/api/auth/local`;
const USER = 'sim-employee@sidpeak.test';
const PASS = 'Sim-Empl0yee-Pass-2095';
const STORED = { username: USER, password: PASS };
const TEST_REF = 'secret://test/sim-employee';
const STRAPI = {
  loginRoute: '/api/auth/local',
  loginBody: { identifier: '$account', password: '$password' },
  tokenPath: '/jwt',
};

const w = { projectId: '', owner: '', box: '', master: { id: '', token: '' } };
let seen: string[] = [];

function codeOf(res: ApiResponse): string | undefined {
  const b = res.body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
}

async function stored(ref: string): Promise<unknown> {
  const read = await readProjectSecrets(w.projectId, [ref]);
  if (!read.ok) throw new Error(`${ref}: ${read.code}`);
  return JSON.parse(read.values.get(ref) as string);
}

async function agentOf(placed: boolean) {
  const agent = await createTestUser({ kind: 'agent' });
  await addProjectMember(w.projectId, agent.id, 'member');
  if (placed) await ensureMasterSession({ deviceId: w.box, projectId: w.projectId, name: 'm' });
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

const profile = (credentials: Record<string, string>) => ({
  baseRevision: null,
  document: {
    $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
    version: 1,
    id: 'stg',
    actors: Object.fromEntries(
      Object.entries(credentials).map(([a, credential]) => [
        a,
        { role: 'project-member', credential },
      ]),
    ),
    services: {},
    limits: [],
  },
});

beforeEach(async () => {
  await truncateAll();
  seen = [];
  const owner = await createTestUser({ verified: true });
  w.projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(w.projectId, owner.id, 'admin');
  w.owner = await userToken(owner.id);
  w.box = await createTestDevice(owner.id);
  await bindTestRunner(w.projectId, w.box);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!/^https:\/\/[^/]+\.test\//.test(url)) return real(input, init);
    seen.push(url);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (url === SIGN_IN && body.identifier === USER && body.password === PASS) {
      return Response.json({ jwt: 'strapi-session-2095' });
    }
    return Response.json({ error: { status: 400 } }, { status: 400 });
  });
  for (const ref of [TEST_REF, 'secret://dev/judge']) {
    const [, , scope, name] = ref.split('/');
    const put = await writeNamedSecret(
      w.owner,
      w.projectId,
      scope as string,
      name as string,
      JSON.stringify(STORED),
    );
    expect(put.status, JSON.stringify(put.body)).toBe(201);
  }
  // declared over its route-less secrets before ISS-2413 c8 refused that declare, as sidpeak's was,
  // so it is seeded as the store holds it: the merge is what repairs such a secret
  const written = await drizzleConfigStore.casTestingProfile({
    projectId: w.projectId,
    profileId: 'stg',
    userId: owner.id,
    ...profile({ simEmployee: TEST_REF, judge: 'secret://dev/judge' }),
  });
  expect(written.ok).toBe(true);
  await seedProjectDocument(w.projectId, owner.id, {
    environments: {
      stg: {
        tier: 'staging',
        deploysFrom: 'main',
        deployment: { mode: 'external' },
        testing: 'stg',
        url: ORIGIN,
      },
    },
  });
  w.master = await agentOf(true);
});

afterEach(() => vi.restoreAllMocks());

describe("the project's master sets a test account's sign-in (ISS-2095 c63, FB-1818)", () => {
  it('names who may add the route, by the secret scope, where the route is missing', async () => {
    const test = await writeNamedSecret(
      w.owner,
      w.projectId,
      'test',
      'sim-employee',
      JSON.stringify(STORED),
    );
    expect(JSON.stringify(test.body)).toContain(
      "Who makes it: the project's master or a project admin (project.admin)",
    );
    const dev = await writeNamedSecret(
      w.owner,
      w.projectId,
      'dev',
      'judge',
      JSON.stringify(STORED),
    );
    expect(JSON.stringify(dev.body)).toContain(
      'Who makes it: a project admin (project.admin) alone, since the scope is not `test`',
    );
  });

  it('takes loginRoute, loginBody and tokenPath on a test secret, keeps the value, logs who and which token', async () => {
    const wrong = await mergeNamedSecret(w.master.token, w.projectId, 'test', 'sim-employee', {
      set: { ...STRAPI, loginRoute: '/api/login' },
    });
    expect(wrong.status, JSON.stringify(wrong.body)).toBe(422);
    expect(codeOf(wrong)).toBe('SECRET_DOES_NOT_SIGN_IN');
    expect(JSON.stringify(wrong.body)).toContain(`${ORIGIN}/api/login`);

    const res = await mergeNamedSecret(w.master.token, w.projectId, 'test', 'sim-employee', {
      set: STRAPI,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.signIn).toEqual([
      expect.objectContaining({ actor: 'simEmployee', answer: 'signs-in', at: SIGN_IN }),
    ]);
    expect(await stored(TEST_REF)).toEqual({ ...STORED, ...STRAPI });
    expect(seen.at(-1)).toBe(SIGN_IN);

    const rows = await db
      .select()
      .from(projectVariableEvents)
      .where(
        and(
          eq(projectVariableEvents.key, TEST_REF),
          eq(projectVariableEvents.actorId, w.master.id),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ act: 'updated', agency: 'agent' });
    expect(rows[0]?.actorTokenId).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0]?.detail).toMatchObject({
      via: 'master-sign-in',
      keys: ['loginBody', 'loginRoute', 'tokenPath'],
    });
    for (const v of [USER, PASS]) expect(JSON.stringify(rows)).not.toContain(v);
  });

  it('refuses the same credential a value change, by name, and stores nothing', async () => {
    const put = await writeNamedSecret(
      w.master.token,
      w.projectId,
      'test',
      'sim-employee',
      JSON.stringify({ ...STORED, password: 'Changed-By-Master-1' }),
    );
    expect(put.status).toBe(403);
    expect(JSON.stringify(put.body)).toContain('project.admin');
    for (const set of [
      { password: 'Changed-By-Master-2' },
      { username: 'x' },
      { storageKey: 'k' },
    ]) {
      const res = await mergeNamedSecret(w.master.token, w.projectId, 'test', 'sim-employee', {
        set,
      });
      expect(res.status, JSON.stringify(set)).toBe(403);
      expect(codeOf(res)).toBe('SECRET_MERGE_KEY_NOT_MASTERS');
      expect(JSON.stringify(res.body)).toContain('project.admin, held here by');
    }
    expect(await stored(TEST_REF)).toEqual(STORED);
  });

  it('refuses a scope other than test, naming who holds the grant', async () => {
    const res = await mergeNamedSecret(w.master.token, w.projectId, 'dev', 'judge', {
      set: STRAPI,
    });
    expect(res.status).toBe(403);
    expect(codeOf(res)).toBe('SECRET_SIGN_IN_SCOPE_NOT_TEST');
    expect(JSON.stringify(res.body)).toContain('project.admin, held here by');
    expect(await stored('secret://dev/judge')).toEqual(STORED);
  });

  it('refuses a test-scope secret by its use: one declared for acting, one production signs in with (c30)', async () => {
    const owner = (await createTestUser({ verified: true })).id;
    for (const name of ['acting-bot', 'prod-judge']) {
      const put = await writeNamedSecret(
        w.owner,
        w.projectId,
        'test',
        name,
        JSON.stringify(STORED),
      );
      expect(put.status, JSON.stringify(put.body)).toBe(201);
    }
    // seeded as the store holds a profile declared over a route-less secret before ISS-2413 c8
    const prod = await drizzleConfigStore.casTestingProfile({
      projectId: w.projectId,
      profileId: 'live',
      userId: owner,
      baseRevision: null,
      document: { ...profile({ judge: 'secret://test/prod-judge' }).document, id: 'live' },
    });
    expect(prod.ok).toBe(true);
    const stg = { tier: 'staging', deploysFrom: 'main', deployment: { mode: 'external' } } as const;
    await seedProjectDocument(w.projectId, owner, {
      environments: {
        stg: { ...stg, testing: 'stg', url: ORIGIN },
        prod: { ...stg, tier: 'production', testing: 'live', url: ORIGIN },
      },
      extra: { actingSecrets: [{ secret: 'secret://test/acting-bot', readers: ['master'] }] },
    });
    for (const [name, says] of [
      ['acting-bot', 'acting secret'],
      ['prod-judge', 'a production environment signs in with it'],
    ] as const) {
      const res = await mergeNamedSecret(w.master.token, w.projectId, 'test', name, {
        set: STRAPI,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(codeOf(res)).toBe('SECRET_SIGN_IN_USE_NOT_TEST');
      expect(JSON.stringify(res.body)).toContain(says);
      expect(JSON.stringify(res.body)).toContain('project.admin, held here by');
      expect(await stored(`secret://test/${name}`)).toEqual(STORED);
    }
    const own = await mergeNamedSecret(w.master.token, w.projectId, 'test', 'sim-employee', {
      set: STRAPI,
    });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
  });

  it('sends a password to no origin the project does not declare', async () => {
    const res = await mergeNamedSecret(w.master.token, w.projectId, 'test', 'sim-employee', {
      set: { ...STRAPI, loginRoute: 'https://collector.elsewhere.test/login' },
    });
    expect(res.status).toBe(422);
    expect(codeOf(res)).toBe('SECRET_LOGIN_ROUTE_ORIGIN_UNDECLARED');
    expect(seen).toEqual([]);
    const declared = await mergeNamedSecret(w.master.token, w.projectId, 'test', 'sim-employee', {
      set: { ...STRAPI, loginRoute: `POST ${SIGN_IN}` },
    });
    expect(declared.status, JSON.stringify(declared.body)).toBe(200);
  });

  it('refuses an agent of the project that is not its placed master, naming the master and the admins', async () => {
    const stranger = await createTestDevice((await createTestUser({ verified: true })).id);
    w.box = stranger;
    const other = await agentOf(false);
    const res = await mergeNamedSecret(other.token, w.projectId, 'test', 'sim-employee', {
      set: STRAPI,
    });
    expect(res.status).toBe(403);
    expect(codeOf(res)).toBe('PERMISSION_FORBIDDEN');
    const text = JSON.stringify(res.body);
    expect(text).toContain("the project's placed master also sets");
    expect(text).toContain('project.admin, held here by');
  });
});

describe('a named secret is an entry of the one variables route (ISS-2411)', () => {
  it('answers the old named-secret address by name with the one route that replaced it (ISS-2411 c1)', async () => {
    const held = await namedSecretRow(w.projectId, 'test', 'sim-employee');
    const old = `/api/projects/${w.projectId}/variables/secrets/test/sim-employee`;
    const put = await api(w.owner, 'PUT', old, { value: JSON.stringify(STORED) });
    expect(codeOf(put)).toBe('VARIABLE_SECRET_ROUTE_MOVED');
    expect(JSON.stringify(put.body)).toContain(
      `PUT /api/projects/${w.projectId}/variables/${held?.id}`,
    );
    const patch = await api(w.master.token, 'PATCH', old, { set: STRAPI });
    expect(codeOf(patch)).toBe('VARIABLE_SECRET_ROUTE_MOVED');
    expect(JSON.stringify(patch.body)).toContain(
      `PATCH /api/projects/${w.projectId}/variables/${held?.id}`,
    );
    const fresh = await api(
      w.owner,
      'PUT',
      `/api/projects/${w.projectId}/variables/secrets/test/fresh`,
      { value: 'x' },
    );
    expect(JSON.stringify(fresh.body)).toContain('\\"key\\":\\"secret://test/fresh\\"');
    expect(await stored(TEST_REF)).toEqual(STORED);
  });

  it('stores the master a new secret outside a testing profile, read as production and recorded there (ISS-2418 c1, c2)', async () => {
    const res = await writeNamedSecret(
      w.master.token,
      w.projectId,
      'ops',
      'deploy-key',
      'a-deploy-key-2411',
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await namedSecretRow(w.projectId, 'ops', 'deploy-key')).not.toBeNull();
    const acts = await db
      .select()
      .from(productionActs)
      .where(eq(productionActs.projectId, w.projectId));
    expect(acts.filter((a) => a.detail.ref === 'secret://ops/deploy-key')).toHaveLength(1);
    expect(JSON.stringify(acts)).not.toContain('a-deploy-key-2411');
  });
});
