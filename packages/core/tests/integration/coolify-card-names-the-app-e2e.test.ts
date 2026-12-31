/**
 * ISS-2404 c6 (FB-1881): each call that changes a Coolify app, built from its card alone, reaches the
 * intended app first time on a project of two bindings, one of them deploying two apps.
 * @direct-test-of packages/core/src/integration-door/cards.ts
 * @direct-test-of packages/core/src/integration-door/coolify-env-routes.ts
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cardText } from '../../src/lib/door-catalog.js';
import { servedDoorCatalog } from '../../src/mcp/door-catalog.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { registerAllIntegrations, seedDeployBinding } from '../helpers/release-world.js';

const WEB = { id: 't-web', label: 'web', resourceUuid: 'web-uuid' };
const CORE = { id: 't-core', label: 'core', resourceUuid: 'core-uuid' };
const BOT = { id: 't-bot', label: 'bot', resourceUuid: 'bot-uuid' };
const MOUNT = '/etc/app/server.yaml';

const writes: string[] = [];
let coolify: Server | null = null;
let token = '';
let project = '';

beforeAll(async () => {
  testEnv();
  coolify = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const path = new URL(String(req.url), 'http://coolify').pathname;
      const method = String(req.method);
      if (method !== 'GET') writes.push(`${method} ${path}`);
      res.setHeader('content-type', 'application/json');
      const app = /^\/api\/v1\/applications\/([^/]+)\/(envs|storages)/.exec(path);
      if (!app) return res.end(JSON.stringify({ deployments: [] }));
      if (app[2] === 'storages') {
        const file = { uuid: `${app[1]}-s`, mount_path: MOUNT, content: 'a', is_directory: false };
        return res.end(JSON.stringify(method === 'GET' ? { file_storages: [file] } : {}));
      }
      if (method === 'GET') {
        return res.end(JSON.stringify([{ uuid: 'e1', key: 'K', value: 'v', is_preview: false }]));
      }
      res.end(JSON.stringify({ uuid: 'e1', message: 'ok' }));
    });
  });
  await new Promise<void>((done) => coolify?.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`;
  await import('../../src/index.js');
  registerAllIntegrations();
  const owner = await createTestUser({ verified: true });
  token = await userToken(owner.id);
  project = (await createTestProject(owner.id)).id;
  await addProjectMember(project, owner.id, 'admin');
  await seedDeployBinding(project, owner.id, { baseUrl, targets: [WEB] });
  await seedDeployBinding(project, owner.id, { baseUrl, targets: [CORE, BOT] });
}, 120_000);

afterAll(async () => {
  await closeWorld();
  await new Promise<void>((done) => (coolify ? coolify.close(() => done()) : done()));
});

/** Reads the card, then the route it names, and picks core's binding and app from that answer. */
async function nameCore(door: string): Promise<Doc> {
  const found = servedDoorCatalog().doors.find((d) => d.id === door);
  const text = found ? cardText(found).replace(/\s+/g, ' ') : '';
  const read = /GET \/api\/projects\/:projectId(\/integrations\/coolify) /.exec(text)?.[1];
  expect(text).toContain('`integrations[].id`, `integrations[].targets[].resourceUuid`');
  const listed = await api(token, 'GET', `/api/projects/${project}${read}`);
  const bindings = (listed.body as Doc).integrations as Doc[];
  const binding = bindings.find((i) => (i.targets as Doc[]).some((t) => t.label === 'core'));
  const app = ((binding?.targets ?? []) as Doc[]).find((t) => t.label === 'core');
  return { integrationId: binding?.id, resourceUuid: app?.resourceUuid };
}

const route = (tail: string) => `/api/projects/${project}/integrations/coolify/${tail}`;

describe('a call built from its card alone changes the intended app first time', () => {
  it.each([
    ['PUT', 'env/:key', 'env/K', { value: 'v2' }, 'PATCH /api/v1/applications/core-uuid/envs'],
    ['DELETE', 'env/:key', 'env/K', {}, 'DELETE /api/v1/applications/core-uuid/envs/e1'],
    [
      'PUT',
      'mounts',
      'mounts',
      { mountPath: MOUNT, content: 'b' },
      'PATCH /api/v1/applications/core-uuid/storages',
    ],
  ] as const)('%s %s', async (method, door, path, body, reached) => {
    const named = await nameCore(`${method} /api/projects/:projectId/integrations/coolify/${door}`);
    writes.length = 0;
    const res = await api(token, method, route(path), { ...named, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(writes).toEqual([reached]);
  });
});
