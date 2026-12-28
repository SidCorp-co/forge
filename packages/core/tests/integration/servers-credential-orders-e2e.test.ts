/**
 * An order never stores or serves an embedded credential (ISS-1883, REQ-126 BC-8), through the app
 * against real Postgres: each planted shape is refused by name before storage (ISS-1889: by the allowlist of its action),
 * and the legitimate look-alikes (a digest, an image reference, a password-file path) are ordered.
 *
 * @direct-test-of packages/core/src/servers/rules.ts
 * @direct-test-of packages/core/src/servers/order-shapes.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let member: string;

const order = (token: string, server: string, action: string, params?: unknown) =>
  api(token, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    action,
    ...(params === undefined ? {} : { params }),
  });

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  member = await userToken(memberUser.id);
  const owner = await userToken(ownerUser.id);
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: name('dev-k8s'),
    role: 'api',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}, 120_000);

describe('an order never stores or serves an embedded credential (ISS-1883, BC-8)', () => {
  const PW = 'Zq7fakePw41';
  const plants: Record<string, [string, unknown]> = {
    pgUrl: [
      'set_env',
      { target: 'deployment/api', env: { DATABASE_URL: `postgres://app:${PW}@db:5432/app` } },
    ],
    redisEmptyUser: [
      'set_env',
      { target: 'deployment/api', env: { REDIS_URL: `redis://:${PW}@cache:6379/0` } },
    ],
    libpq: [
      'set_env',
      {
        target: 'deployment/api',
        env: { DSN: `host=db port=5432 user=app password=${PW} dbname=app` },
      },
    ],
    inlinePgpassword: [
      'set_command',
      { target: 'deployment/api', command: ['sh', '-c', `PGPASSWORD=${PW} pg_dump app`] },
    ],
    longFlagInEnv: [
      'set_env',
      { target: 'deployment/api', env: { OPTS: `--port 5432 --password ${PW}` } },
    ],
    mysqlGlued: [
      'set_command',
      { target: 'deployment/api', command: ['mysql', '-uroot', `-p${PW}`, 'db'] },
    ],
  };
  const passes: Record<string, [string, unknown]> = {
    digest: [
      'set_env',
      { target: 'deployment/api', env: { IMAGE_DIGEST: `sha256:${'a'.repeat(64)}` } },
    ],
    imageRef: [
      'set_env',
      { target: 'deployment/api', env: { IMAGE: 'registry.example/app/hub-api:v1.4.2' } },
    ],
    passwordFile: [
      'set_env',
      { target: 'deployment/api', env: { DB_PASSWORD_FILE: '/run/secrets/pw' } },
    ],
    secretReference: [
      'set_env',
      { target: 'deployment/api', env: { DB_SETTING: 'secret://hub-db-credentials' } },
    ],
    seededC12: [
      'set_command',
      {
        target: 'deployment/api',
        container: 'worker',
        command: ['php', 'artisan', 'queue:work', '--queue=emails', '--tries=3', '--name=default'],
      },
    ],
  };

  it('refuses each planted shape by name before storage, with no part of the password in the refusal or the history', async () => {
    const server = name('dev-k8s');
    for (const [label, [action, params]] of Object.entries(plants)) {
      const res = await order(member, server, action, params);
      expect(res.status, label).toBeGreaterThanOrEqual(400);
      const text = JSON.stringify(res.body);
      expect(text, label).toMatch(/SERVER_COMMAND_PARAM_(?:SHAPE|SECRET)/);
      expect(text, label).not.toContain(PW);
    }
    const stored = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE params::text LIKE ${`%${PW}%`} OR result::text LIKE ${`%${PW}%`}`,
    );
    expect(stored[0]?.n).toBe('0');
    const history = await api(
      member,
      'GET',
      `/api/projects/${projectId}/servers/commands?server=${server}`,
    );
    expect(JSON.stringify(history.body)).not.toContain(PW);
  });

  it('still orders a digest, an image reference, a password-file path, a secret reference and the seeded c12 command', async () => {
    const server = name('dev-k8s');
    for (const [label, [action, params]] of Object.entries(passes)) {
      const res = await order(member, server, action, params);
      expect(res.status, `${label} ${JSON.stringify(res.body)}`).toBe(201);
    }
  });
});
