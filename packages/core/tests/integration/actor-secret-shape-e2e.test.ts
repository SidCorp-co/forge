import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { type ApiResponse, api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { writeNamedSecret } from '../helpers/named-secret.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { placedMasterToken } from '../helpers/support-master.js';

// @direct-test-of packages/core/src/project-config/actor-secret-shape.ts
// @direct-test-of packages/core/src/project-config/secret-write.ts
// @direct-test-of packages/core/src/project-config/testing-secrets-routes.ts
// @direct-test-of packages/core/src/project-config/policy-schema.ts
// @direct-test-of packages/core/src/capabilities/holdings.ts
// @direct-test-of packages/core/src/capabilities/check.ts
// ISS-2413 c8 (FB-1917), planted with orvio's prod profile: actor owner, a bare-password secret; a stand-in answers, never orvio.

const ORIGIN = 'https://orvio.example.test';
const LOGIN = `${ORIGIN}/account/login`;
const EMAIL = 'shop-owner@orvio.example.test';
const BARE = 'Orvio-0wner-bare-2413-c8';
const REF = 'secret://test/orvio-owner';
const SIGN_IN = { loginRoute: LOGIN, email: EMAIL, loginAuth: 'basic' };

const w = { projectId: '', token: '', ownerId: '' };
let seen: { headers: Record<string, string>; body: unknown }[] = [];

const store = (name: string, value: string) =>
  writeNamedSecret(w.token, w.projectId, 'test', name, value);

const declare = (actors: Record<string, Record<string, unknown>>, baseRevision: number | null) =>
  api(w.token, 'PUT', `/api/projects/${w.projectId}/testing-profiles/prod`, {
    baseRevision,
    document: {
      $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
      version: 1,
      id: 'prod',
      actors: Object.fromEntries(
        Object.entries(actors).map(([a, more]) => [a, { role: 'project-member', ...more }]),
      ),
      services: {},
      limits: [],
    },
  });

const codes = (r: ApiResponse) =>
  ((r.body as { error?: { refusals?: { code: string }[] } }).error?.refusals ?? []).map(
    (x) => x.code,
  );

beforeEach(async () => {
  await truncateAll();
  seen = [];
  const owner = await createTestUser({ verified: true });
  w.ownerId = owner.id;
  w.projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(w.projectId, owner.id, 'admin');
  w.token = await userToken(owner.id);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(ORIGIN)) return real(input, init);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    seen.push({ headers, body: init?.body });
    const basic = `Basic ${Buffer.from(`${EMAIL}:${BARE}`).toString('base64')}`;
    if (url === LOGIN && init?.body === undefined && headers.authorization === basic) {
      return Response.json({ token: 'orvio-session-c8' });
    }
    return Response.json({ code: 'BASIC_REQUIRED' }, { status: 401 });
  });
  await seedProjectDocument(w.projectId, owner.id, {
    environments: {
      prod: {
        tier: 'production',
        deploysFrom: 'main',
        deployment: { mode: 'external' },
        url: ORIGIN,
        testing: 'prod',
      },
    },
  });
  const stored = await store('orvio-owner', BARE);
  expect(stored.status, JSON.stringify(stored.body)).toBeLessThan(300);
});

afterEach(() => vi.restoreAllMocks());

describe('a testing secret judge-login cannot use is refused at the declare and the store (ISS-2413 c8)', () => {
  it("refuses orvio's owner declared over a bare password with no sign-in on the profile, naming the shapes", async () => {
    const out = await declare({ owner: { credential: REF } }, null);
    expect(out.status, JSON.stringify(out.body)).toBe(422);
    expect(codes(out)).toEqual(['TESTING_ACTOR_SECRET_UNUSABLE']);
    const said = JSON.stringify(out.body);
    expect(said).toContain('`signIn`');
    expect(said).toContain('loginAuth');
    expect(said).not.toContain(BARE);
  });

  it('takes the bare password where the profile holds the route and email, and the store signs in with Basic', async () => {
    const declared = await declare({ owner: { credential: REF, signIn: SIGN_IN } }, null);
    expect(declared.status, JSON.stringify(declared.body)).toBeLessThan(300);
    const again = await store('orvio-owner', BARE);
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300);
    expect(seen.length).toBeGreaterThan(0);
    expect(
      seen.every((s) => s.body === undefined && s.headers.authorization?.startsWith('Basic ')),
    ).toBe(true);
  });

  it("answers the actor's sign-in beside the secret, so judge-login composes it", async () => {
    await declare({ owner: { credential: REF, signIn: SIGN_IN } }, null);
    const master = await placedMasterToken(w.ownerId, w.projectId);
    const read = await api(
      master,
      'GET',
      `/api/jobs/self/testing-profiles/prod/secrets?actor=owner&environment=prod&project=${w.projectId}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect((read.body as { signIn: unknown }).signIn).toEqual(SIGN_IN);
  });

  it('names services for an API token where the declare over a bare value holds no sign-in', async () => {
    const out = await declare({ owner: { credential: REF } }, null);
    const refusal = JSON.stringify(out.body);
    expect(refusal).toContain('bare value');
    expect(refusal).toContain('`services`');
  });

  it('refuses a bare password stored over an actor whose profile holds no sign-in, naming the shapes', async () => {
    const usable = JSON.stringify({ ...SIGN_IN, password: BARE });
    expect((await store('clerk', usable)).status).toBeLessThan(300);
    const declared = await declare({ clerk: { credential: 'secret://test/clerk' } }, null);
    expect(declared.status, JSON.stringify(declared.body)).toBeLessThan(300);
    const bare = await store('clerk', BARE);
    expect(bare.status, JSON.stringify(bare.body)).toBe(422);
    expect(codes(bare)).toEqual(['SECRET_SHAPE_NOT_SIGN_IN']);
    const said = JSON.stringify(bare.body);
    expect(said).toContain('actor `clerk`');
    expect(said).toContain('`signIn`');
    expect(said).toContain('loginAuth');
    expect(said).not.toContain(BARE);
  });

  it('refuses a sign-in shaped value an actor cannot sign in with, keeping the value held', async () => {
    const usable = JSON.stringify({ ...SIGN_IN, password: BARE });
    expect((await store('clerk', usable)).status).toBeLessThan(300);
    await declare({ clerk: { credential: 'secret://test/clerk' } }, null);
    const routeless = await store('clerk', JSON.stringify({ email: EMAIL, password: BARE }));
    expect(routeless.status, JSON.stringify(routeless.body)).toBe(422);
    expect(codes(routeless)).toEqual(['SECRET_SHAPE_NOT_SIGN_IN']);
    expect(JSON.stringify(routeless.body)).not.toContain(BARE);
  });

  it('gives no warning where the actor holds the sign-in a bare value needs', async () => {
    await declare({ owner: { credential: REF, signIn: SIGN_IN } }, null);
    const again = await store('orvio-owner', BARE);
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300);
    expect(again.body).not.toHaveProperty('warnings');
  });
});

describe('an account the capability check holds can sign in, or says what it lacks (ISS-2413 c12)', () => {
  const owner = async () => {
    const res = await api(w.token, 'POST', `/api/projects/${w.projectId}/capabilities/check`, {
      want: 'a test account to sign in as the shop owner',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { held } = (
      res.body as { check: { held: { name: string; what: string; door: string }[] } }
    ).check;
    return held.find((h) => h.name === 'prod/owner');
  };
  const profileSignIn = (change: ReturnType<typeof sql>) =>
    rows(sql`UPDATE project_testing_profiles SET document = ${change}
      WHERE project_id = ${w.projectId}::uuid AND profile_id = 'prod'`);

  it('reads a plain password whose profile lost its sign-in as not signing in yet, then as held once it is back', async () => {
    await declare({ owner: { credential: REF, signIn: SIGN_IN } }, null);
    // as a password stored before the store refused one: the profile holds no sign-in over it
    await profileSignIn(sql`document #- '{actors,owner,signIn}'`);
    const lacking = await owner();
    expect(lacking?.what).toContain('cannot sign in yet');
    expect(lacking?.what).toContain('`signIn`');
    expect(lacking?.door).toContain('testing-profiles/prod');
    expect(lacking?.door).toContain('never reading or retyping the password');
    expect(JSON.stringify(lacking)).not.toContain(BARE);
    await profileSignIn(
      sql`jsonb_set(document, '{actors,owner,signIn}', ${JSON.stringify(SIGN_IN)}::jsonb)`,
    );
    const held = await owner();
    expect(held?.what).not.toContain('cannot sign in yet');
    expect(held?.what).toContain('signs in on prod');
  });
});
