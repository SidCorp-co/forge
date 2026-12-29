/**
 * ISS-2362 (REQ-162): a project with no deploy binding has its Coolify application created on a
 * server its organisation holds, at its master's ask, and bound to it; the env and deploy doors take
 * it at once. Another project's master and a plain member are refused by name; an organisation that
 * holds no server is refused naming who adds one. Against a throwaway Postgres and a local stub
 * Coolify only: no live Coolify is reached.
 *
 * @direct-test-of packages/core/src/integration-door/coolify-create-app.ts
 * @direct-test-of packages/core/src/integration-door/coolify-routes.ts
 * @direct-test-of packages/core/src/integrations/deploy/coolify/client.ts
 * @direct-test-of packages/core/src/project-config/bindings.ts
 * @direct-test-of packages/core/src/project-config/bindings-many.ts
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { registerAllIntegrations } from '../helpers/release-world.js';
import { placedMasterToken } from '../helpers/support-master.js';

const SRV04 = { uuid: 'srv04uuid0000000000000a', name: 'srv04' };
const SRV05 = { uuid: 'srv05uuid0000000000000b', name: 'srv05' };
const NEW_APP = 'newapp00000000000000000c';

/** The stub Coolify: what it holds and every request it was sent. */
const calls: { method: string; path: string; body: Doc }[] = [];
const apps: { uuid: string; name: string }[] = [];
const envs = new Map<string, string>();
let servers = [SRV04];
let coolify: Server | null = null;
let coolifyUrl = '';

let adminToken = '';
let masterToken = '';
let otherMasterToken = '';
let memberSession = '';
let lonelyMasterToken = '';
let lonelyOwnerName = '';
let galewshot = '';
let lonely = '';

function answer(method: string, path: string, body: Doc): [number, unknown] {
  if (method === 'GET' && path === '/api/v1/servers') return [200, servers];
  if (method === 'GET' && path === '/api/v1/projects') return [200, []];
  if (method === 'POST' && path === '/api/v1/projects')
    return [201, { uuid: 'cproj0000000000000000d' }];
  if (method === 'POST' && /^\/api\/v1\/applications\/(public|dockerimage)$/.test(path)) {
    apps.push({ uuid: NEW_APP, name: String(body.name) });
    return [201, { uuid: NEW_APP, domains: 'http://galewshot.test' }];
  }
  if (method === 'GET' && path === '/api/v1/applications') return [200, apps];
  if (path === `/api/v1/applications/${NEW_APP}/envs`) {
    if (method === 'GET') {
      return [200, [...envs].map(([key, value]) => ({ uuid: `e-${key}`, key, value }))];
    }
    envs.set(String(body.key), String(body.value));
    return [201, { uuid: `e-${String(body.key)}` }];
  }
  if (method === 'POST' && path === '/api/v1/deploy') {
    return [200, { deployments: [{ deployment_uuid: 'dep-1' }] }];
  }
  return [404, { message: 'not found' }];
}

async function orgConnection(orgId: string): Promise<void> {
  const { pendingConnectionRow, createConnection } = await import(
    '../../src/integrations/index.js'
  );
  await createConnection(
    pendingConnectionRow({
      ownerType: 'org',
      ownerId: orgId,
      provider: 'coolify',
      displayName: 'org coolify',
      config: { baseUrl: coolifyUrl },
      secrets: { apiToken: 'stub-token-not-a-secret' },
    }),
  );
}

beforeAll(async () => {
  testEnv();
  coolify = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      const url = new URL(String(req.url), 'http://coolify');
      const method = String(req.method);
      const body = raw ? (JSON.parse(raw) as Doc) : {};
      calls.push({ method, path: url.pathname, body });
      const [status, out] = answer(method, url.pathname, body);
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out));
    });
  });
  await new Promise<void>((done) => coolify?.listen(0, '127.0.0.1', done));
  coolifyUrl = `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`;

  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();

  const owner = await createTestUser({ verified: true });
  adminToken = await userToken(owner.id);
  // the master's account is a plain member of the project and no admin of the organisation
  const masterUser = await createTestUser({ verified: true });
  memberSession = await userToken(masterUser.id);

  const project = await createTestProject(owner.id);
  galewshot = project.id;
  await addProjectMember(galewshot, owner.id, 'admin');
  await addProjectMember(galewshot, masterUser.id, 'member');
  await orgConnection(project.orgId);
  masterToken = await placedMasterToken(masterUser.id, galewshot);

  const other = await createTestProject(owner.id, { orgId: project.orgId });
  await addProjectMember(other.id, masterUser.id, 'admin');
  otherMasterToken = await placedMasterToken(masterUser.id, other.id);

  const lonelyOwner = await createTestUser({ verified: true });
  const { userNames } = await import('../../src/lib/people.js');
  lonelyOwnerName = (await userNames([lonelyOwner.id])).get(lonelyOwner.id) ?? '';
  if (!lonelyOwnerName) throw new Error('the lonely owner has no name to be named by');
  const lonelyProject = await createTestProject(lonelyOwner.id);
  lonely = lonelyProject.id;
  await addProjectMember(lonely, lonelyOwner.id, 'admin');
  lonelyMasterToken = await placedMasterToken(lonelyOwner.id, lonely);
}, 120_000);

afterAll(async () => {
  await closeWorld();
  await new Promise<void>((done) => (coolify ? coolify.close(() => done()) : done()));
});

beforeEach(() => {
  calls.length = 0;
});

const create = (projectId: string) =>
  `/api/projects/${projectId}/integrations/coolify/create-application`;

const ASK = {
  server: 'srv04',
  name: 'galewshot-web',
  portsExposes: '3000',
  source: {
    kind: 'git',
    repository: 'https://github.com/example/galewshot',
    branch: 'main',
    buildPack: 'nixpacks',
  },
};

const codes = (body: Doc): string[] => (body.error?.refusals ?? []).map((r: Doc) => r.code);
const said = (body: Doc): string => JSON.stringify(body.error ?? body);

describe('another project’s master and a plain member (c2)', () => {
  it('refuses another project’s master by name, creating nothing', async () => {
    const res = await api(otherMasterToken, 'POST', create(galewshot), ASK);
    expect(res.status).toBe(403);
    expect(said(res.body)).toContain('PAT_PROJECT_OUTSIDE_FENCE');
    expect(calls).toEqual([]);
  });

  it('refuses a member’s own session, naming the master who holds the act', async () => {
    const res = await api(memberSession, 'POST', create(galewshot), ASK);
    expect(res.status).toBe(403);
    expect(said(res.body)).toContain('project.admin');
    expect(said(res.body)).toContain('placed master session holds it');
    expect(calls).toEqual([]);
  });
});

describe('an organisation that holds no server (c3)', () => {
  it('refuses, saying no server is held and who adds one', async () => {
    const res = await api(lonelyMasterToken, 'POST', create(lonely), ASK);
    expect(codes(res.body)).toEqual(['COOLIFY_NO_SERVER_HELD']);
    expect(said(res.body)).toContain('Forge holds no server');
    expect(said(res.body)).toContain(lonelyOwnerName);
    expect(calls).toEqual([]);
    const [bound] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM integration_bindings WHERE project_id = ${lonely}`,
    );
    expect(bound?.n).toBe(0);
  });
});

describe('the master of a project with no deploy binding (c1, c2)', () => {
  it('names the servers held when the asked one is none of them, creating nothing', async () => {
    servers = [SRV04, SRV05];
    const res = await api(masterToken, 'POST', create(galewshot), { ...ASK, server: 'srv09' });
    servers = [SRV04];
    expect(codes(res.body)).toEqual(['COOLIFY_SERVER_UNRESOLVED']);
    expect(said(res.body)).toContain('srv04, srv05');
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('creates the application on srv04 and binds it to the project', async () => {
    const res = await api(masterToken, 'POST', create(galewshot), ASK);
    expect(res.status, said(res.body)).toBe(200);
    expect(res.body.application).toMatchObject({ uuid: NEW_APP, server: 'srv04' });
    const made = calls.find((c) => c.path === '/api/v1/applications/public');
    expect(made?.body).toMatchObject({
      server_uuid: SRV04.uuid,
      project_uuid: 'cproj0000000000000000d',
      git_repository: 'https://github.com/example/galewshot',
      ports_exposes: '3000',
    });
    const bound = await rows<{ role: string; config: Doc; owner_type: string }>(sql`
      SELECT b.role, b.config, c.owner_type FROM integration_bindings b
        JOIN integration_connections c ON c.id = b.connection_id
       WHERE b.project_id = ${galewshot} AND b.provider = 'coolify' AND b.active`);
    expect(bound.map((b) => [b.role, b.owner_type, b.config.targets?.[0]?.resourceUuid])).toEqual([
      ['deploy', 'org', NEW_APP],
    ]);
  });

  it('serves the new application on the env and deploy doors at once', async () => {
    const env = `/api/projects/${galewshot}/integrations/coolify/env`;
    const put = await api(adminToken, 'PUT', `${env}/PORT`, { value: '3000' });
    expect(put.status, said(put.body)).toBe(200);
    expect(envs.get('PORT')).toBe('3000');
    const listed = await api(adminToken, 'GET', env);
    expect(listed.status, said(listed.body)).toBe(200);
    expect(listed.body.resourceUuid).toBe(NEW_APP);
    const targets = await api(
      adminToken,
      'GET',
      `/api/projects/${galewshot}/integrations/coolify/targets`,
    );
    expect(targets.status, said(targets.body)).toBe(200);
    expect(JSON.stringify(targets.body)).toContain(NEW_APP);
  });

  it('refuses a second ask now the project holds a binding, creating nothing', async () => {
    const res = await api(masterToken, 'POST', create(galewshot), ASK);
    expect(codes(res.body)).toEqual(['COOLIFY_BINDING_HELD']);
    expect(calls).toEqual([]);
  });
});
