/**
 * ISS-2402 c4 (Orvio): a git project whose production is an Autoflow store built from `platform/`
 * declares it as a binding scoped to that folder, and reads what the store serves as the
 * environment's state. A binding naming no folder is refused naming the field; a store that cannot
 * be read says what to bind. Against real Postgres; only the store is a stub.
 *
 * @direct-test-of packages/core/src/project-config/environment-state.ts
 * @direct-test-of packages/core/src/project-config/deployment-rules.ts
 */

import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { encryptJson } from '../../src/integrations/vault.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

let store: Server;
let base = '';
let answers = true;

beforeAll(async () => {
  store = createServer((_req, res) => {
    res.writeHead(answers ? 200 : 401, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        data: {
          backendWorkflows: [
            { id: '1', code: 'checkout', version: 4, published_at: '2026-12-01T00:00:00Z' },
            { id: '2', code: 'unpublished', version: 1, published_at: null },
          ],
          backendRoutes: [],
        },
      }),
    );
  });
  await new Promise<void>((done) => store.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((done) => store.close(() => done()));
});

let projectId: string;
let token: string;
let ownerId: string;

beforeEach(async () => {
  await truncateAll();
  answers = true;
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
});

async function bindStore(path: string | null): Promise<string> {
  const connectionId = randomUUID();
  const bindingId = randomUUID();
  const config = { baseUrl: base, shop: 'orvio', storeId: '83', ...(path ? { path } : {}) };
  const secrets = encryptJson({
    accessToken: 'sat_planted',
    accessTokenExpiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
  });
  await db.execute(sql`
    INSERT INTO integration_connections (id, owner_type, owner_id, provider, config, secrets_enc, active)
    VALUES (${connectionId}, 'user', ${ownerId}, 'autoflow', ${JSON.stringify(config)}::jsonb, ${secrets}, true)`);
  await db.execute(sql`
    INSERT INTO integration_bindings (id, connection_id, project_id, provider, role, label, active, config)
    VALUES (${bindingId}, ${connectionId}, ${projectId}, 'autoflow', 'deploy', 'store', true,
            ${JSON.stringify(config)}::jsonb)`);
  return bindingId;
}

const environments = (binding: string) =>
  ({
    production: {
      tier: 'production',
      deploysFrom: 'main',
      deployment: { binding, trigger: 'on-request' },
    },
  }) as never;

async function writeDocument(binding: string) {
  const held = await seedProjectDocument(projectId, ownerId, {
    environments: { production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } } } as never,
  });
  return api(token, 'PUT', `/api/projects/${projectId}/config`, {
    baseRevision: 1,
    document: { ...held, environments: environments(binding) },
  });
}

describe('a git project binds the store it deploys', () => {
  it('takes an Autoflow binding scoped to a folder, and reads what the store serves', async () => {
    const written = await writeDocument(await bindStore('platform/'));
    expect(written.status, JSON.stringify(written.body)).toBeLessThan(300);
    const state = await api(token, 'GET', `/api/projects/${projectId}/environments/production/state`);
    expect(state.body).toMatchObject({
      state: 'published',
      evidence: 'store-read',
      store: { provider: 'autoflow', shop: 'orvio', storeId: '83', repoPath: 'platform/' },
      workflows: [{ code: 'checkout', version: 4, publishedAt: '2026-12-01T00:00:00Z' }],
    });
  });

  it('refuses a binding naming no folder, naming the field', async () => {
    const written = await writeDocument(await bindStore(null));
    expect(written.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(written.body)).toContain('GITLESS_BINDING_ON_GIT_SOURCE');
    expect(JSON.stringify(written.body)).toContain('target.path');
  });

  it('says what to bind where the store cannot be read', async () => {
    const binding = await bindStore('platform/');
    await seedProjectDocument(projectId, ownerId, { environments: environments(binding) });
    answers = false;
    const state = await api(token, 'GET', `/api/projects/${projectId}/environments/production/state`);
    expect(state.body).toMatchObject({ state: 'unknown' });
    expect(JSON.stringify(state.body)).toContain('bind it again');
    expect(JSON.stringify(state.body)).toContain(binding);
  });
});
