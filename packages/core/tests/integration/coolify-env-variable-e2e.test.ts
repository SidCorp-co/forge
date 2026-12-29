/**
 * ISS-1547 — the Coolify env door's `fromVariable`, over HTTP against a throwaway Postgres and a
 * local Coolify: a protected project variable reaches the bound application with core reading it
 * server-side, and the value is in no request, answer, delivery row or log line (the planted value is
 * searched for in each). Plain `value` behaviour is pinned beside it.
 *
 * @direct-test-of packages/core/src/integration-door/coolify-env-routes.ts
 * @direct-test-of packages/core/src/release-batch/coolify-env.ts
 * @direct-test-of packages/core/src/project-config/variable-for-app.ts
 *
 * ISS-2359 c5 (FB-1770): `fromVariable` also takes a stored secret by its `secret://<scope>/<name>` ref.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { symbols } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import {
  registerAllIntegrations,
  seedDeployBinding,
  seedProjectDocument,
} from '../helpers/release-world.js';

/** A protected project variable's value: only core may read it, so it must surface nowhere. */
const VAR_SECRET = 'planted-variable-secret-5be07';
const WEB = { id: 't-web', label: 'web', resourceUuid: 'web-uuid' };
/** A named secret's value, placed by its ref: it too must surface nowhere. */
const NAMED_SECRET = 'planted-named-secret-for-the-env-door';
const NAMED_REF = 'secret://prod/sender-password';

/** The application's variables as the local Coolify holds them, key to value. */
const held = new Map<string, string>();
const calls: string[] = [];
const logged: string[] = [];
const answers: string[] = [];
let coolify: Server | null = null;
let adminToken = '';
let memberToken = '';
let wired = '';
let bindingId = '';

beforeAll(async () => {
  testEnv();
  coolify = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      const method = String(req.method);
      calls.push(method);
      res.setHeader('content-type', 'application/json');
      if (!/^\/api\/v1\/applications\/web-uuid\/envs/.test(String(req.url))) {
        res.statusCode = 404;
        res.end('{}');
        return;
      }
      if (method === 'GET') {
        res.end(
          JSON.stringify(
            [...held].map(([key, value], i) => ({
              uuid: `env-${i}`,
              key,
              value,
              real_value: value,
              is_preview: false,
            })),
          ),
        );
        return;
      }
      const body = JSON.parse(raw || '{}') as Doc;
      held.set(String(body.key), String(body.value));
      res.statusCode = 201;
      res.end(JSON.stringify({ uuid: 'env-new' }));
    });
  });
  await new Promise<void>((done) => coolify?.listen(0, '127.0.0.1', done));
  const coolifyUrl = `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`;

  await import('../../src/index.js');
  registerAllIntegrations();
  const { logger } = await import('../../src/lib/logger.js');
  const stream = (logger as unknown as Record<symbol, { write: (line: string) => unknown }>)[
    symbols.streamSym
  ];
  if (!stream) throw new Error('the logger exposes no stream to read its lines from');
  stream.write = (line: string) => logged.push(line);
  logger.level = 'trace';

  const admin = await createTestUser({ verified: true });
  adminToken = await userToken(admin.id);
  const member = await createTestUser({ verified: true });
  memberToken = await userToken(member.id);
  const { id } = await createTestProject(admin.id);
  wired = id;
  await addProjectMember(wired, admin.id, 'admin');
  await addProjectMember(wired, member.id, 'member');
  bindingId = await seedDeployBinding(wired, admin.id, { baseUrl: coolifyUrl, targets: [WEB] });
  await seedProjectDocument(wired, admin.id, {
    defaultBranch: 'main',
    promotions: [{ from: 'main', to: 'production', via: 'merge' }],
    environments: {
      live: {
        tier: 'production',
        deploysFrom: 'production',
        deployment: { binding: bindingId, trigger: 'on-request' },
      },
      staging: { tier: 'staging', deploysFrom: 'main', deployment: { mode: 'external' } },
    } as never,
  });
  const make = async (key: string, environment: string | null, isProtected = true) => {
    const res = await api(adminToken, 'POST', `/api/projects/${wired}/variables`, {
      key,
      value: VAR_SECRET,
      environment,
      type: 'secret',
      protected: isProtected,
    });
    if (res.status >= 300) throw new Error(`seeding ${key}: ${JSON.stringify(res.body)}`);
  };
  await make('LLM_KEY', 'live');
  await make('SHARED_KEY', null);
  await make('STAGING_ONLY', 'staging', false);
  const named = await api(adminToken, 'PUT', `/api/projects/${wired}/variables/secrets/prod/sender-password`, {
    value: NAMED_SECRET,
  });
  if (named.status >= 300) throw new Error(`seeding ${NAMED_REF}: ${JSON.stringify(named.body)}`);
}, 120_000);

afterAll(async () => {
  await closeWorld();
  await new Promise<void>((done) => (coolify ? coolify.close(() => done()) : done()));
});

beforeEach(() => {
  held.clear();
  calls.length = 0;
});

const codes = (res: { body: Doc }): string[] =>
  (res.body.error?.refusals ?? []).map((r: Doc) => r.code);
const detailOf = (res: { body: Doc }) => String(res.body.error?.refusals?.[0]?.detail);

async function put(key: string, body: Doc, token = adminToken) {
  const res = await api(token, 'PUT', `/api/projects/${wired}/integrations/coolify/env/${key}`, {
    resourceUuid: WEB.resourceUuid,
    ...body,
  });
  answers.push(JSON.stringify(res.body));
  return { status: res.status, body: res.body as Doc };
}

const writes = () => calls.filter((m) => m !== 'GET');

describe('fromVariable (ISS-1547)', () => {
  it('c1: writes the protected variable into the bound app and answers its fingerprint only', async () => {
    const res = await put('GWORK_LLM_KEY', { fromVariable: 'LLM_KEY' });
    expect([res.status, res.body.action, res.body.fromVariable]).toEqual([
      200,
      'created',
      'LLM_KEY',
    ]);
    expect(res.body.fingerprint).toMatch(/\S{8,}/);
    expect(held.get('GWORK_LLM_KEY')).toBe(VAR_SECRET);
    expect(JSON.stringify(res.body)).not.toContain(VAR_SECRET);
  });

  it("c1: the binding's own environment may be named, and an every-environment variable is read", async () => {
    const named = await put('K1', { fromVariable: 'LLM_KEY', environment: 'live' });
    const shared = await put('K2', { fromVariable: 'SHARED_KEY' });
    expect([named.status, shared.status]).toEqual([200, 200]);
    expect(held.get('K2')).toBe(VAR_SECRET);
  });

  it('ISS-2359 c5: places a stored secret named by its ref, answering its fingerprint only', async () => {
    const res = await put('SMTP_PASSWORD', { fromVariable: NAMED_REF });
    expect([res.status, res.body.action, res.body.fromVariable], JSON.stringify(res.body)).toEqual([
      200,
      'created',
      NAMED_REF,
    ]);
    expect(res.body.fingerprint).toMatch(/\S{8,}/);
    expect(held.get('SMTP_PASSWORD')).toBe(NAMED_SECRET);
    expect(answers.filter((a) => a.includes(NAMED_SECRET))).toEqual([]);
    expect(logged.filter((l) => l.includes(NAMED_SECRET))).toEqual([]);
  });

  it('ISS-2359 c5: a ref the project holds no secret at is refused naming it, nothing written', async () => {
    const res = await put('K', { fromVariable: 'secret://prod/no-such-secret' });
    expect([res.status, codes(res)]).toEqual([422, ['COOLIFY_ENV_VARIABLE_UNKNOWN']]);
    expect(detailOf(res)).toContain('secret://prod/no-such-secret');
    expect(detailOf(res)).toContain(NAMED_REF);
    expect(held.has('K')).toBe(false);
  });

  it('c2: a plain value still sets the key as before', async () => {
    const res = await put('PLAIN', { value: 'plain-value' });
    expect([res.status, res.body.action, res.body.fingerprint]).toEqual([
      200,
      'created',
      undefined,
    ]);
    expect(held.get('PLAIN')).toBe('plain-value');
  });

  it('refuses both sources, neither, and an environment beside a plain value, by name', async () => {
    const both = await put('K', { value: 'x', fromVariable: 'LLM_KEY' });
    const neither = await put('K', {});
    const stray = await put('K', { value: 'x', environment: 'live' });
    for (const res of [both, neither, stray]) {
      expect([res.status, codes(res)]).toEqual([422, ['COOLIFY_ENV_SOURCE_INVALID']]);
    }
    expect(detailOf(both)).toContain('both value and fromVariable');
    expect(detailOf(neither)).toContain('neither value nor fromVariable');
    expect(writes()).toEqual([]);
  });

  it('c3: an unknown variable is refused naming it and what the project holds', async () => {
    const res = await put('K', { fromVariable: 'NO_SUCH_KEY' });
    expect([res.status, codes(res)]).toEqual([422, ['COOLIFY_ENV_VARIABLE_UNKNOWN']]);
    expect(detailOf(res)).toContain('NO_SUCH_KEY');
    expect(detailOf(res)).toContain('LLM_KEY');
    expect(held.has('K')).toBe(false);
  });

  it('c3: a variable held only at another environment, and an environment the binding does not deploy, are refused naming both', async () => {
    const other = await put('K', { fromVariable: 'STAGING_ONLY' });
    expect([other.status, codes(other)]).toEqual([
      422,
      ['COOLIFY_ENV_VARIABLE_ENVIRONMENT_MISMATCH'],
    ]);
    for (const named of ['STAGING_ONLY', '`staging`', '`live`']) {
      expect(detailOf(other)).toContain(named);
    }
    const asked = await put('K', { fromVariable: 'LLM_KEY', environment: 'staging' });
    expect([asked.status, codes(asked)]).toEqual([
      422,
      ['COOLIFY_ENV_VARIABLE_ENVIRONMENT_MISMATCH'],
    ]);
    expect(detailOf(asked)).toContain('`staging`');
    expect(held.has('K')).toBe(false);
  });

  it('c4: a member without deploys.run is refused as for a plain value, nothing read or written', async () => {
    const res = await put('K', { fromVariable: 'LLM_KEY' }, memberToken);
    const plain = await put('K', { value: 'x' }, memberToken);
    expect([res.status, plain.status]).toEqual([403, 403]);
    expect(res.body).toEqual(plain.body);
    expect(calls).toEqual([]);
  });

  it('c4: the variable value is in no answer, delivery row or log line', async () => {
    await put('LEAK_CHECK', { fromVariable: 'LLM_KEY' });
    expect(answers.filter((a) => a.includes(VAR_SECRET))).toEqual([]);
    const stored = await rows<Doc>(sql`
      SELECT payload, response, error_message FROM integration_deliveries WHERE binding_id = ${bindingId}`);
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored)).not.toContain(VAR_SECRET);
    const envLines = logged.filter((l) => l.includes('/integrations/coolify/env/'));
    expect(envLines.length).toBeGreaterThan(0);
    expect(envLines.filter((l) => l.includes(VAR_SECRET))).toEqual([]);
  });
});
