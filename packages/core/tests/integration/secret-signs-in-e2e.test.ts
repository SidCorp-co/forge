/**
 * A testing profile's actor secret is tried when it is written (ISS-937). forge's
 * `secret://dev/qa` was written 2026-09-30, the QA member's password changed after, and nothing
 * said so until judge K162's `POST /api/auth/local` answered 401 INVALID_CREDENTIALS five weeks
 * later. Now the write signs in once at the environment naming the profile, through the shape
 * `forge-runner judge-login` reads: a value the environment refuses is refused by name and the
 * value held before is kept; a write made while the environment cannot answer is kept and flags
 * the actor unusable on its profile until a write that signs in clears it; a shape the probe
 * cannot use is stored and named, never sent. No answer, log line or stored row holds the value.
 * Against real Postgres, with the environment's sign-in stubbed — never forge-dev.
 *
 * @direct-test-of packages/core/src/project-config/secret-write.ts
 * @direct-test-of packages/core/src/project-config/actor-sign-in.ts
 * @direct-test-of packages/core/src/integrations/deploy/sign-in-probe.ts
 * @direct-test-of packages/core/src/project-config/secret-routes.ts
 * @direct-test-of packages/core/src/project-config/routes.ts
 * @direct-test-of packages/core/src/project-config/variables-named-secret.ts
 */

import fs from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { logger } from '../../src/lib/logger.js';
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

const ORIGIN = 'https://qa.forge.example.test';
const SIGN_IN = `${ORIGIN}/api/auth/local`;
// a Strapi sign-in, as SidDesk's reads it: the account under `identifier` (ISS-1083)
const STRAPI_SIGN_IN = `${ORIGIN}/api/auth/login`;
const EMAIL = 'qa-member-937@forge-dev.test';
const RIGHT = 'Corr3ct-H0rse-Battery-937';
const WRONG = 'Tr0ub4dor-drifted-937';
const secret = (password: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: 'forge-member',
    loginRoute: '/api/auth/local',
    email: EMAIL,
    password,
    ...extra,
  });

const w = { projectId: '', token: '' };
// a spy on a writer whose overloads vitest cannot name: every call passes through, its first text kept
const spy = vi.spyOn as unknown as (
  target: object,
  method: string,
) => { mockImplementation(f: (...args: unknown[]) => unknown): void };
let environment: 'up' | 'down' | 'busy' = 'up';
let seen: { url: string; body: Record<string, unknown> }[] = [];

const put = (scope: string, name: string, value: string) =>
  writeNamedSecret(w.token, w.projectId, scope, name, value);

async function ok(r: Promise<ApiResponse>, status = 200): Promise<Record<string, unknown>> {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function profile(id = 'dev') {
  const body = await ok(api(w.token, 'GET', `/api/projects/${w.projectId}/testing-profiles/${id}`));
  return body.signIn as {
    actors: Record<string, { usable: boolean | null; checkedAt: string | null; says: string }>;
    services: Record<string, { usable: null; says: string }>;
  };
}

function writeProfile(id: string, actors: Record<string, string>, services = {}) {
  return ok(
    api(w.token, 'PUT', `/api/projects/${w.projectId}/testing-profiles/${id}`, {
      baseRevision: null,
      document: {
        $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
        version: 1,
        id,
        actors: Object.fromEntries(
          Object.entries(actors).map(([a, ref]) => [
            a,
            { role: 'project-member', credential: ref },
          ]),
        ),
        services,
        limits: [],
      },
    }),
  );
}

const refusalCodes = (res: ApiResponse) =>
  ((res.body.error as { refusals?: { code: string }[] } | undefined)?.refusals ?? []).map(
    (r) => r.code,
  );

const storedValue = async () =>
  (
    await rows<{ v: string }>(
      sql`SELECT encode(value_enc, 'hex') AS v FROM project_secrets WHERE scope = 'dev' AND name = 'qa'`,
    )
  )[0]?.v;

beforeEach(async () => {
  await truncateAll();
  environment = 'up';
  seen = [];
  const owner = await createTestUser({ verified: true });
  w.projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(w.projectId, owner.id, 'admin');
  w.token = await userToken(owner.id);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(ORIGIN)) return real(input, init);
    seen.push({ url, body: JSON.parse(String(init?.body)) });
    if (environment === 'down') {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    }
    if (environment === 'busy') return Response.json({}, { status: 503 });
    const body = seen[seen.length - 1]?.body ?? {};
    if (url === SIGN_IN && body.email === EMAIL && body.password === RIGHT) {
      return Response.json({ token: 'session-token-937' });
    }
    if (url === STRAPI_SIGN_IN) {
      if (body.identifier === EMAIL && body.password === RIGHT) {
        // SidDesk answers its token as `data.jwt` (ISS-1094), not a top-level `token`
        return Response.json({ data: { jwt: 'session-token-1083', user: { id: 1 } } });
      }
      return Response.json(
        { error: { message: 'identifier and password are required' } },
        { status: 400 },
      );
    }
    return Response.json(
      { error: { code: 'INVALID_CREDENTIALS', message: 'invalid credentials' } },
      { status: 401 },
    );
  });
  // a profile names only a stored secret, so each is written once before the profile exists; an
  // actor's is a sign-in, since a declare over one judge-login cannot use is refused (ISS-2413 c8)
  await ok(put('dev', 'qa', secret('written-before-the-profile-937')), 201);
  await ok(put('dev', 'store-key', 'store-service-key-937-planted'), 201);
  await ok(put('dev', 'lone', secret('written-before-the-profile-937')), 201);
  await writeProfile(
    'dev',
    { member: 'secret://dev/qa' },
    { store: { access: 'readonly', credential: 'secret://dev/store-key' } },
  );
  await writeProfile('lone', { admin: 'secret://dev/lone' });
  await seedProjectDocument(w.projectId, owner.id, {
    environments: {
      qa: {
        tier: 'staging',
        deploysFrom: 'main',
        deployment: { mode: 'external' },
        testing: 'dev',
        url: ORIGIN,
      },
    },
  });
});

afterEach(() => vi.restoreAllMocks());

describe('an actor secret is tried at its environment when it is written (ISS-937)', () => {
  it('a value that signs in is kept, and the profile reads the actor usable', async () => {
    const before = await profile();
    expect(before.actors.member).toMatchObject({ usable: null });
    expect(before.actors.member?.says).toContain('did not name it');

    const body = await ok(put('dev', 'qa', secret(RIGHT)));
    expect(body.signIn).toEqual([
      expect.objectContaining({
        profile: 'dev',
        actor: 'member',
        environment: 'qa',
        answer: 'signs-in',
        at: SIGN_IN,
        status: 200,
      }),
    ]);
    // one POST, to the deployment the profile's environment names, in the field its route reads
    expect(seen).toEqual([{ url: SIGN_IN, body: { email: EMAIL, password: RIGHT } }]);
    const after = await profile();
    expect(after.actors.member).toMatchObject({ usable: true, checkedAt: expect.any(String) });
  });

  it('an account named identifier signs in under that name, and beside email is refused by name (ISS-1083)', async () => {
    const strapi = (extra: Record<string, unknown>) =>
      JSON.stringify({ loginRoute: '/api/auth/login', password: RIGHT, ...extra });
    const body = await ok(put('dev', 'qa', strapi({ identifier: EMAIL })));
    expect(body.signIn).toEqual([
      expect.objectContaining({ actor: 'member', answer: 'signs-in', at: STRAPI_SIGN_IN }),
    ]);
    expect(seen).toEqual([{ url: STRAPI_SIGN_IN, body: { identifier: EMAIL, password: RIGHT } }]);

    seen = [];
    const both = await put('dev', 'qa', strapi({ identifier: EMAIL, email: EMAIL }));
    expect(both.status, JSON.stringify(both.body)).toBe(422);
    expect(refusalCodes(both)).toEqual(['SECRET_SHAPE_NOT_SIGN_IN']);
    expect(JSON.stringify(both.body)).toContain('names `email` and `identifier` at once');
    expect(seen).toEqual([]);
  });

  it('a value the environment refuses is refused by name, and the value held before is kept', async () => {
    await ok(put('dev', 'qa', secret(RIGHT)));
    const held = await storedValue();

    const res = await put('dev', 'qa', secret(WRONG));
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    const error = res.body.error as {
      code: string;
      refusals: { code: string; path: string; detail: string }[];
    };
    expect(error.refusals).toEqual([
      expect.objectContaining({
        code: 'SECRET_DOES_NOT_SIGN_IN',
        path: '/testing-profiles/dev/actors/member',
      }),
    ]);
    const detail = error.refusals[0]?.detail ?? '';
    for (const named of [
      'testing profile `dev`',
      'actor `member`',
      'environment `qa`',
      SIGN_IN,
      '401 INVALID_CREDENTIALS',
      'Nothing was written',
    ]) {
      expect(detail).toContain(named);
    }
    expect(await storedValue()).toBe(held);
    expect((await profile()).actors.member).toMatchObject({ usable: true });
  });

  it('a write made while the environment cannot answer is kept and flags the actor until one signs in', async () => {
    environment = 'down';
    const down = await ok(put('dev', 'qa', secret(RIGHT)));
    expect(down.signIn).toEqual([
      expect.objectContaining({ answer: 'unconfirmed', environment: 'qa', status: null }),
    ]);
    const flagged = (await profile()).actors.member;
    expect(flagged).toMatchObject({ usable: false, checkedAt: expect.any(String) });
    expect(flagged?.says).toContain('unusable');
    expect(flagged?.says).toContain('environment `qa`');
    expect(flagged?.says).toContain('could not be reached (ECONNREFUSED)');
    const listed = await ok(api(w.token, 'GET', `/api/projects/${w.projectId}/testing-profiles`));
    expect(listed.profiles).toContainEqual(
      expect.objectContaining({
        profileId: 'dev',
        signIn: expect.objectContaining({
          actors: { member: expect.objectContaining({ usable: false }) },
        }),
      }),
    );

    environment = 'busy';
    await ok(put('dev', 'qa', secret(RIGHT)));
    expect((await profile()).actors.member?.says).toContain('answered 503');

    environment = 'up';
    await ok(put('dev', 'qa', secret(RIGHT)));
    expect((await profile()).actors.member).toMatchObject({ usable: true });
  });

  it('a bare value is stored with a warning naming signIn, a sign-in shape judge-login cannot use is refused, and nothing is sent (ISS-2413 c8)', async () => {
    const plain = await ok(put('dev', 'qa', `${EMAIL}:${RIGHT}`));
    expect(plain.signIn).toEqual([
      expect.objectContaining({ actor: 'member', answer: 'unprobeable' }),
    ]);
    expect(plain.warnings).toEqual([expect.stringContaining('actor `member`')]);
    expect(JSON.stringify(plain.warnings)).toContain('`signIn`');
    expect((await profile()).actors.member).toMatchObject({ usable: null });
    expect((await profile()).actors.member?.says).toContain('not probed');

    const held = await storedValue();
    const key = await put('dev', 'qa', JSON.stringify({ kind: 'api-key', key: RIGHT }));
    expect(key.status, JSON.stringify(key.body)).toBe(422);
    expect(refusalCodes(key)).toEqual(['SECRET_SHAPE_NOT_SIGN_IN']);
    expect(JSON.stringify(key.body)).toContain('(kind `api-key`) names no `password`');
    expect(await storedValue()).toBe(held);

    // a path no environment's origin answers: the profile is named by no environment
    const lone = await ok(put('dev', 'lone', secret(RIGHT)));
    expect(lone.signIn).toEqual([
      expect.objectContaining({ profile: 'lone', actor: 'admin', answer: 'unprobeable' }),
    ]);
    expect(JSON.stringify(lone.signIn)).toContain('no environment names this profile');

    // a service's credential is the credential itself
    const store = await ok(put('dev', 'store-key', secret(RIGHT)));
    expect(store.signIn).toEqual([
      expect.objectContaining({ profile: 'dev', service: 'store', answer: 'unprobeable' }),
    ]);
    expect((await profile()).services.store?.says).toContain('not probed');
    expect(seen).toEqual([]);
  });
});

describe('a sign-in check answers, logs and stores no value (ISS-937)', () => {
  it('no answer, log line or stored row holds the value or its account', async () => {
    // the integration run logs nothing (LOG_LEVEL silent): every line core would write is written here
    const level = logger.level;
    logger.level = 'trace';
    const said: string[] = [];
    const keep = (chunk: unknown) => {
      said.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString());
    };
    for (const [target, method] of [
      [process.stdout, 'write'],
      [process.stderr, 'write'],
      [fs, 'writeSync'],
      [fs, 'write'],
    ] as const) {
      const original = (target as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
      spy(target, method).mockImplementation((...args) => {
        keep(typeof args[0] === 'number' ? args[1] : args[0]);
        return original?.apply(target, args);
      });
    }
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spy(console, method).mockImplementation((...args) => keep(args.join(' ')));
    }

    const answers: ApiResponse[] = [];
    answers.push(await put('dev', 'qa', secret(RIGHT)));
    answers.push(await put('dev', 'qa', secret(WRONG)));
    environment = 'down';
    answers.push(await put('dev', 'qa', secret(WRONG)));
    answers.push(await put('dev', 'qa', `${EMAIL}:${RIGHT}`));
    answers.push(await api(w.token, 'GET', `/api/projects/${w.projectId}/testing-profiles/dev`));
    answers.push(await api(w.token, 'GET', `/api/projects/${w.projectId}/testing-profiles`));
    answers.push(await api(w.token, 'GET', `/api/projects/${w.projectId}/variables/events`));
    logger.level = level;
    expect(answers.map((a) => a.status)).toEqual([200, 422, 200, 200, 200, 200, 200]);
    expect(said.length, 'no line was written to watch').toBeGreaterThan(0);

    const tables = await rows<{ t: string }>(
      sql`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    for (const value of [RIGHT, WRONG, EMAIL]) {
      for (const a of answers) expect(JSON.stringify(a.body)).not.toContain(value);
      for (const line of said) expect(line).not.toContain(value);
      for (const { t } of tables) {
        const [hit] = await rows<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM ${sql.identifier(t)} AS r WHERE r::text LIKE ${`%${value}%`}`,
        );
        expect(hit?.n, `${t} holds the value`).toBe(0);
      }
    }
    // what is kept of a check: who, where, what it answered — no key could carry a value or length
    const audit = await rows<{ detail: { signIn?: Record<string, unknown>[] } }>(
      sql`SELECT detail FROM project_variable_events WHERE key = 'secret://dev/qa'`,
    );
    const keys = new Set(audit.flatMap((e) => (e.detail.signIn ?? []).flatMap(Object.keys)));
    const kept = ['actor', 'answer', 'at', 'code', 'environment', 'profile', 'says', 'status'];
    expect(keys.has('answer')).toBe(true);
    for (const k of keys) expect(kept, `a check keeps \`${k}\``).toContain(k);
  });
});

describe('the variables door holds the same check and the same refusal (ISS-2143)', () => {
  const base = () => `/api/projects/${w.projectId}/variables`;
  async function variable(ref: string) {
    const listed = await ok(api(w.token, 'GET', base()));
    const found = (listed.variables as { id: string; ref: string | null; version: number }[]).find(
      (v) => v.ref === ref,
    );
    if (!found) throw new Error(`${ref} is not listed as a variable`);
    return found;
  }
  const change = (v: { id: string; version: number }, body: Record<string, unknown>) =>
    api(w.token, 'PUT', `${base()}/${v.id}`, { baseVersion: v.version, ...body });

  it('refuses a value the environment refuses by name, and keeps the value and the version held', async () => {
    await ok(put('dev', 'qa', secret(RIGHT)));
    const held = await storedValue();
    const v = await variable('dev/qa');
    seen = [];
    const res = await change(v, { value: secret(WRONG) });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(JSON.stringify(res.body)).toContain('SECRET_DOES_NOT_SIGN_IN');
    expect(seen).toEqual([{ url: SIGN_IN, body: { email: EMAIL, password: WRONG } }]);
    expect(await storedValue()).toBe(held);
    expect((await variable('dev/qa')).version).toBe(v.version);
  });

  it('stores a value that signs in, moves the version, and keeps the check in the audit row', async () => {
    const v = await variable('dev/qa');
    const res = await change(v, { value: secret(RIGHT) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(RIGHT);
    expect((await variable('dev/qa')).version).toBe(v.version + 1);
    const [audit] = await rows<{ detail: { signIn?: { answer: string }[]; via?: string } }>(
      sql`SELECT detail FROM project_variable_events WHERE key = 'secret://dev/qa' ORDER BY at DESC, id DESC LIMIT 1`,
    );
    expect(audit?.detail).toMatchObject({ via: 'variables', signIn: [{ answer: 'signs-in' }] });
  });

  it('refuses a type, a protection, or a change with no value, by name, and writes nothing', async () => {
    const v = await variable('dev/qa');
    const bodies = [
      { secret: false, value: 'x-2143-plain' },
      { protected: true },
      { secret: true },
    ];
    for (const body of bodies) {
      const res = await change(v, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(JSON.stringify(res.body)).toContain('VARIABLE_NAMED_SECRET');
    }
    expect((await variable('dev/qa')).version).toBe(v.version);
  });

  it('refuses a delete while a testing profile names the secret, and removes one none names', async () => {
    const named = await variable('dev/qa');
    const at = `${base()}/${named.id}?baseVersion=${named.version}`;
    const inUse = await api(w.token, 'DELETE', at);
    expect(inUse.status, JSON.stringify(inUse.body)).toBe(422);
    expect(JSON.stringify(inUse.body)).toContain('SECRET_IN_USE');
    expect(JSON.stringify(inUse.body)).toContain('"/testing-profiles/dev"');
    await variable('dev/qa');

    await ok(put('dev', 'free', 'a-secret-no-profile-names-2143'), 201);
    const free = await variable('dev/free');
    await ok(api(w.token, 'DELETE', `${base()}/${free.id}?baseVersion=${free.version}`));
    const [audit] = await rows<{ detail: { secret?: boolean } }>(
      sql`SELECT detail FROM project_variable_events WHERE key = 'secret://dev/free' AND act = 'deleted'`,
    );
    expect(audit?.detail).toMatchObject({ secret: true });
    const [left] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_secrets WHERE scope = 'dev' AND name = 'free'`,
    );
    expect(left?.n).toBe(0);
  });

  it('answers the old delete route 308 with the variable and its version, and refuses what no variable holds', async () => {
    await ok(put('dev', 'free', 'a-secret-no-profile-names-2143'), 201);
    const free = await variable('dev/free');
    const old = await api(w.token, 'DELETE', `/api/projects/${w.projectId}/secrets/dev/free`);
    expect(old.status, JSON.stringify(old.body)).toBe(308);
    expect(old.headers.get('location')).toBe(`${base()}/${free.id}?baseVersion=${free.version}`);
    expect(old.body).toMatchObject({ code: 'SECRET_MOVED', variable: free.id });
    await variable('dev/free');
    const door = `/api/projects/${w.projectId}/secrets`;
    const gone = await api(w.token, 'DELETE', `${door}/dev/never-held`);
    expect(gone.status).toBe(404);
    expect(JSON.stringify(gone.body)).toContain('SECRET_NOT_FOUND');
    const reserved = await api(w.token, 'DELETE', `${door}/var/anything`);
    expect(reserved.status).toBe(422);
  });
});
