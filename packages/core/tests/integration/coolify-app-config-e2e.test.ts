/**
 * REQ-167 (ISS-2388) — a project agent configures its own Coolify applications through the deploy
 * door, over HTTP against a throwaway Postgres and a local Coolify: it replaces one existing file
 * mount's content (answered with size and digest, never the content), and sets one application's
 * variable from another of its applications without the value reaching it. An application counts as
 * the project's own only where one of its Coolify bindings names it; the project's tier policy
 * bounds an agent; every change is recorded without its value. The planted values are searched for
 * in every answer, delivery row and log line this file causes.
 *
 * @direct-test-of packages/core/src/integration-door/coolify-env-routes.ts
 * @direct-test-of packages/core/src/release-batch/coolify-env.ts
 * @direct-test-of packages/core/src/release-batch/coolify-mounts.ts
 * @direct-test-of packages/core/src/integrations/deploy/coolify/client.ts
 */

import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { symbols } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import {
  registerAllIntegrations,
  seedDeployBinding,
  seedProjectDocument,
} from '../helpers/release-world.js';

/** The bot app's brokerage token: it must reach the server app and surface nowhere else. */
const TOKEN = 'planted-inventory-brokerage-token-7d1e';
/** A secret line inside the mounted file: the mount's content must surface nowhere either. */
const FILE_SECRET = 'planted-mount-secret-3a90';

const SERVER = { id: 't-server', label: 'server', resourceUuid: 'gwork-server-uuid' };
const BOT = { id: 't-bot', label: 'bot', resourceUuid: 'gwork-bot-uuid' };
/** A bound app whose variables Coolify answers without values (no read:sensitive). */
const HIDDEN = { id: 't-hidden', label: 'hidden', resourceUuid: 'hidden-uuid' };
/** A production app of the same project, past an agent's tier. */
const PROD = { id: 't-prod', label: 'prod', resourceUuid: 'prod-uuid' };
/** An app another project binds. */
const THEIRS = { id: 't-theirs', label: 'theirs', resourceUuid: 'their-uuid' };

const MOUNT = '/etc/gwork/server.yaml';
const OTHER_MOUNT = '/etc/gwork/logging.yaml';

interface Mount {
  uuid: string;
  mount_path: string;
  content: string | null;
  is_directory: boolean;
}

const envs = new Map<string, Map<string, string>>();
const mounts = new Map<string, Mount[]>();
const calls: { method: string; path: string }[] = [];
const logged: string[] = [];
const answers: string[] = [];
let coolify: Server | null = null;

let personToken = '';
let agentToken = '';
let outsiderAgent = '';
let project = '';
let other = '';
let serverBinding = '';
let prodBinding = '';

const appEnvs = (app: string) => {
  const held = envs.get(app) ?? new Map<string, string>();
  envs.set(app, held);
  return held;
};

function answerCoolify(method: string, path: string, body: Doc): [number, unknown] {
  const env = /^\/api\/v1\/applications\/([^/]+)\/envs$/.exec(path);
  if (env) {
    const app = decodeURIComponent(env[1] ?? '');
    const held = appEnvs(app);
    if (method === 'GET') {
      return [
        200,
        [...held].map(([key, value], i) =>
          app === HIDDEN.resourceUuid
            ? { uuid: `e-${i}`, key, is_preview: false }
            : { uuid: `e-${i}`, key, value, real_value: value, is_preview: false },
        ),
      ];
    }
    held.set(String(body.key), String(body.value));
    return [201, { uuid: 'e-new' }];
  }
  const storage = /^\/api\/v1\/applications\/([^/]+)\/storages$/.exec(path);
  if (storage) {
    const app = decodeURIComponent(storage[1] ?? '');
    const list = mounts.get(app) ?? [];
    if (method === 'GET') return [200, { persistent_storages: [], file_storages: list }];
    const mount = list.find((m) => m.uuid === body.uuid);
    if (!mount) return [404, { message: 'storage not found' }];
    mount.content = String(body.content);
    return [200, { message: 'Storage updated.' }];
  }
  return [404, { message: 'not found' }];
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
      calls.push({ method, path: url.pathname });
      const [status, answer] = answerCoolify(
        method,
        url.pathname,
        raw ? (JSON.parse(raw) as Doc) : {},
      );
      res.setHeader('content-type', 'application/json');
      res.statusCode = status;
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((done) => coolify?.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`;

  await import('../../src/index.js');
  registerAllIntegrations();
  const { logger } = await import('../../src/lib/logger.js');
  const stream = (logger as unknown as Record<symbol, { write: (line: string) => unknown }>)[
    symbols.streamSym
  ];
  if (!stream) throw new Error('the logger exposes no stream to read its lines from');
  stream.write = (line: string) => logged.push(line);
  logger.level = 'trace';

  const person = await createTestUser({ verified: true });
  personToken = await userToken(person.id);
  project = (await createTestProject(person.id)).id;
  other = (await createTestProject(person.id)).id;
  await addProjectMember(project, person.id, 'admin');
  await addProjectMember(other, person.id, 'admin');
  const agent = await createTestUser({ kind: 'agent' });
  await addProjectMember(project, agent.id, 'admin');
  agentToken = await patToken(agent.id, [project]);
  const outsider = await createTestUser({ kind: 'agent' });
  await addProjectMember(other, outsider.id, 'admin');
  outsiderAgent = await patToken(outsider.id, [other]);

  serverBinding = await seedDeployBinding(project, person.id, { baseUrl, targets: [SERVER] });
  const botBinding = await seedDeployBinding(project, person.id, {
    baseUrl,
    targets: [BOT, HIDDEN],
  });
  prodBinding = await seedDeployBinding(project, person.id, { baseUrl, targets: [PROD] });
  await seedDeployBinding(other, person.id, { baseUrl, targets: [THEIRS] });
  await seedProjectDocument(project, person.id, {
    defaultBranch: 'main',
    promotions: [{ from: 'main', to: 'production', via: 'merge' }],
    environments: {
      'gwork-staging': {
        tier: 'dev',
        deploysFrom: 'main',
        deployment: { binding: serverBinding, trigger: 'on-request' },
      },
      'bot-staging': {
        tier: 'dev',
        deploysFrom: 'main',
        deployment: { binding: botBinding, trigger: 'on-request' },
      },
      live: {
        tier: 'production',
        deploysFrom: 'production',
        deployment: { binding: prodBinding, trigger: 'on-request' },
      },
    } as never,
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
  await new Promise<void>((done) => (coolify ? coolify.close(() => done()) : done()));
});

beforeEach(() => {
  envs.clear();
  mounts.clear();
  calls.length = 0;
  appEnvs(BOT.resourceUuid).set('INVENTORY_BOT_BROKERAGE_TOKEN', TOKEN);
  appEnvs(HIDDEN.resourceUuid).set('INVENTORY_BOT_BROKERAGE_TOKEN', TOKEN);
  appEnvs(THEIRS.resourceUuid).set('INVENTORY_BOT_BROKERAGE_TOKEN', TOKEN);
  for (const app of [SERVER.resourceUuid, PROD.resourceUuid]) {
    mounts.set(app, [
      { uuid: `${app}-m1`, mount_path: MOUNT, content: 'listen: 8080\n', is_directory: false },
      {
        uuid: `${app}-m2`,
        mount_path: OTHER_MOUNT,
        content: `level: info # ${FILE_SECRET}\n`,
        is_directory: false,
      },
      { uuid: `${app}-m3`, mount_path: '/data', content: null, is_directory: true },
    ]);
  }
});

const base = (projectId: string) => `/api/projects/${projectId}/integrations/coolify`;

async function call(
  token: string,
  method: 'GET' | 'PUT',
  path: string,
  body?: Doc,
): Promise<{ status: number; body: Doc }> {
  const res = await api(token, method, path, body);
  answers.push(JSON.stringify(res.body));
  return { status: res.status, body: res.body as Doc };
}

const codes = (res: { body: Doc }): string[] =>
  (res.body.error?.refusals ?? []).map((r: Doc) => r.code);

const writes = () => calls.filter((c) => c.method !== 'GET');

const recorded = () =>
  rows<{ event_name: string; status: string; payload: Doc; response: Doc | null }>(sql`
    SELECT d.event_name, d.status, d.payload, d.response FROM integration_deliveries d
      JOIN integration_bindings b ON b.id = d.binding_id
     WHERE b.project_id = ${project}
       AND (d.event_name LIKE 'deploy.env.%' OR d.event_name LIKE 'deploy.mount.%')
     ORDER BY d.created_at`);

const NEW_CONTENT = `listen: 9090\nbroker: inventory # ${FILE_SECRET}-new\n`;
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('the gwork staging case (c1, c2, c7)', () => {
  it('edits the named mount, leaves the others, and answers size and digest, never content', async () => {
    const res = await call(agentToken, 'PUT', `${base(project)}/mounts`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      mountPath: MOUNT,
      content: NEW_CONTENT,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      resourceUuid: SERVER.resourceUuid,
      mountPath: MOUNT,
      action: 'updated',
      size: Buffer.byteLength(NEW_CONTENT),
      sha256: digest(NEW_CONTENT),
    });
    const [edited, untouched, dir] = mounts.get(SERVER.resourceUuid) ?? [];
    expect(edited?.content).toBe(NEW_CONTENT);
    expect(untouched?.content).toBe(`level: info # ${FILE_SECRET}\n`);
    expect(dir?.content).toBeNull();
    expect(writes()).toEqual([
      { method: 'PATCH', path: `/api/v1/applications/${SERVER.resourceUuid}/storages` },
    ]);

    const listed = await call(
      agentToken,
      'GET',
      `${base(project)}/mounts?integrationId=${serverBinding}&resourceUuid=${SERVER.resourceUuid}`,
    );
    expect(listed.body.mounts).toContainEqual({
      mountPath: MOUNT,
      isDirectory: false,
      size: Buffer.byteLength(NEW_CONTENT),
      sha256: digest(NEW_CONTENT),
    });
  });

  it('sets the server variable from the bot app without the value reaching the agent', async () => {
    const res = await call(
      agentToken,
      'PUT',
      `${base(project)}/env/INVENTORY_BOT_BROKERAGE_TOKEN`,
      {
        integrationId: serverBinding,
        resourceUuid: SERVER.resourceUuid,
        fromApplication: { resourceUuid: BOT.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
      },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      key: 'INVENTORY_BOT_BROKERAGE_TOKEN',
      action: 'created',
      fromApplication: {
        resourceUuid: BOT.resourceUuid,
        targetLabel: 'bot',
        key: 'INVENTORY_BOT_BROKERAGE_TOKEN',
      },
    });
    expect(appEnvs(SERVER.resourceUuid).get('INVENTORY_BOT_BROKERAGE_TOKEN')).toBe(TOKEN);
    const listed = await call(
      agentToken,
      'GET',
      `${base(project)}/env?integrationId=${serverBinding}&resourceUuid=${SERVER.resourceUuid}`,
    );
    expect(listed.body.env).toContainEqual({
      key: 'INVENTORY_BOT_BROKERAGE_TOKEN',
      value: '********',
      isPreview: false,
    });
  });
});

describe('outside the project, refused by name and nothing changes (c4)', () => {
  it('a source application another project binds', async () => {
    const res = await call(agentToken, 'PUT', `${base(project)}/env/STOLEN`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      fromApplication: { resourceUuid: THEIRS.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
    });
    expect(codes(res)).toEqual(['COOLIFY_APPLICATION_NOT_BOUND']);
    expect(JSON.stringify(res.body)).toContain(THEIRS.resourceUuid);
    expect(appEnvs(SERVER.resourceUuid).has('STOLEN')).toBe(false);
    expect(calls.filter((c) => c.path.includes(THEIRS.resourceUuid))).toEqual([]);
  });

  it("a destination or mount on an application the project's bindings do not name", async () => {
    const env = await call(agentToken, 'PUT', `${base(project)}/env/K`, {
      integrationId: serverBinding,
      resourceUuid: THEIRS.resourceUuid,
      fromApplication: { resourceUuid: BOT.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
    });
    const mount = await call(agentToken, 'PUT', `${base(project)}/mounts`, {
      integrationId: serverBinding,
      resourceUuid: THEIRS.resourceUuid,
      mountPath: MOUNT,
      content: 'x',
    });
    expect(codes(env)).toEqual(['COOLIFY_TARGET_UNRESOLVED']);
    expect(codes(mount)).toEqual(['COOLIFY_TARGET_UNRESOLVED']);
    expect(writes()).toEqual([]);
  });

  it("another project's agent reaches none of this project's applications", async () => {
    const res = await call(outsiderAgent, 'PUT', `${base(project)}/mounts`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      mountPath: MOUNT,
      content: 'x',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(writes()).toEqual([]);
  });

  it('a mount path the application does not hold, or holds as a directory, creates nothing', async () => {
    for (const mountPath of ['/etc/gwork/missing.yaml', '/data']) {
      const res = await call(agentToken, 'PUT', `${base(project)}/mounts`, {
        integrationId: serverBinding,
        resourceUuid: SERVER.resourceUuid,
        mountPath,
        content: 'x',
      });
      expect(codes(res)).toEqual(['COOLIFY_MOUNT_UNKNOWN']);
      expect(JSON.stringify(res.body)).toContain(MOUNT);
    }
    expect(writes()).toEqual([]);
  });

  it('a source key the source does not hold, or holds hidden, writes nothing', async () => {
    const missing = await call(agentToken, 'PUT', `${base(project)}/env/K`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      fromApplication: { resourceUuid: BOT.resourceUuid, key: 'NOT_THERE' },
    });
    const hidden = await call(agentToken, 'PUT', `${base(project)}/env/K`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      fromApplication: { resourceUuid: HIDDEN.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
    });
    expect(codes(missing)).toEqual(['COOLIFY_ENV_KEY_UNKNOWN']);
    expect(codes(hidden)).toEqual(['COOLIFY_ENV_SOURCE_UNREADABLE']);
    expect(writes()).toEqual([]);
  });

  it('two sources at once are refused by name', async () => {
    const res = await call(agentToken, 'PUT', `${base(project)}/env/K`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      value: 'v',
      fromApplication: { resourceUuid: BOT.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
    });
    expect(codes(res)).toEqual(['COOLIFY_ENV_SOURCE_INVALID']);
    expect(writes()).toEqual([]);
  });
});

describe("past the agent's tier (c5)", () => {
  it('refuses an agent on production naming who grants it, and changes nothing; a person may', async () => {
    const listedProd = prodBinding;
    const byAgent = await call(agentToken, 'PUT', `${base(project)}/mounts`, {
      integrationId: listedProd,
      resourceUuid: PROD.resourceUuid,
      mountPath: MOUNT,
      content: NEW_CONTENT,
    });
    const copy = await call(agentToken, 'PUT', `${base(project)}/env/K`, {
      integrationId: listedProd,
      resourceUuid: PROD.resourceUuid,
      fromApplication: { resourceUuid: BOT.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
    });
    for (const res of [byAgent, copy]) {
      expect(codes(res)).toEqual(['TIER_ACT_EXCEEDS']);
      expect(JSON.stringify(res.body)).toContain('a project admin who is a person');
    }
    expect(writes()).toEqual([]);
    expect(mounts.get(PROD.resourceUuid)?.[0]?.content).toBe('listen: 8080\n');

    const byPerson = await call(personToken, 'PUT', `${base(project)}/mounts`, {
      integrationId: listedProd,
      resourceUuid: PROD.resourceUuid,
      mountPath: MOUNT,
      content: NEW_CONTENT,
    });
    expect(byPerson.status, JSON.stringify(byPerson.body)).toBe(200);
  });
});

describe('the record (c3, c6)', () => {
  it('names the actor, application, path or keys and outcome, and holds no value or content', async () => {
    const before = (await recorded()).length;
    await call(agentToken, 'PUT', `${base(project)}/mounts`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      mountPath: MOUNT,
      content: NEW_CONTENT,
    });
    await call(agentToken, 'PUT', `${base(project)}/env/INVENTORY_BOT_BROKERAGE_TOKEN`, {
      integrationId: serverBinding,
      resourceUuid: SERVER.resourceUuid,
      fromApplication: { resourceUuid: BOT.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
    });
    const rowsNow = (await recorded()).slice(before);
    expect(rowsNow.map((r) => [r.event_name, r.status])).toEqual([
      ['deploy.mount.updated', 'ok'],
      ['deploy.env.created', 'ok'],
    ]);
    const [mountRow, envRow] = rowsNow;
    expect(mountRow?.payload).toMatchObject({
      mountPath: MOUNT,
      resourceUuid: SERVER.resourceUuid,
      size: Buffer.byteLength(NEW_CONTENT),
    });
    expect(typeof mountRow?.payload.actorId).toBe('string');
    expect(envRow?.payload).toMatchObject({
      keys: ['INVENTORY_BOT_BROKERAGE_TOKEN'],
      resourceUuid: SERVER.resourceUuid,
      fromApplication: { resourceUuid: BOT.resourceUuid, key: 'INVENTORY_BOT_BROKERAGE_TOKEN' },
    });
  });

  it('the planted values are in no answer, record or log line, on success and on failure', async () => {
    const everything = [
      ...answers,
      ...logged,
      ...(await recorded()).map((r) => JSON.stringify(r)),
    ].join('\n');
    expect(answers.length).toBeGreaterThan(5);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain(FILE_SECRET);
  });
});
