/**
 * A machine role is prose and an infra agent's report is kept in typed shapes only, the rest withheld (ISS-1889)
 * (ISS-1847, REQ-126 BC-8, round 6), through the app against real Postgres.
 *
 * @direct-test-of packages/core/src/servers/service.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let owner: string;
let member: string;

const list = (body: Body, key: string) => body[key] as Record<string, unknown>[];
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
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: name('dev-k8s'),
    role: 'api',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}, 120_000);

describe('a machine role and an agent report are screened like the order (ISS-1847 c8 round 6)', () => {
  it('refuses a credential in a role on declare and on update, and nothing is stored', async () => {
    const taken = name('role-leak');
    for (const role of [
      'DB_PASSWORD=Secret123',
      'db root pw: Secret123',
      'root password: Secret123',
    ]) {
      const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
        name: taken,
        role,
        kind: 'host',
        environment: 'dev',
      });
      expect(res.status, role).toBe(422);
      expect(JSON.stringify(res.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
      expect(JSON.stringify(res.body)).toContain('write a reason, not a value');
      expect(JSON.stringify(res.body)).not.toContain('Secret123');
    }
    const upd = await api(owner, 'PATCH', `/api/projects/${projectId}/servers/${name('dev-k8s')}`, {
      role: 'root password: Secret123',
    });
    expect(upd.status).toBe(422);
    const read = await api(owner, 'GET', `/api/projects/${projectId}/servers`);
    const servers = list(read.body, 'servers');
    expect(servers.some((x) => x.name === taken)).toBe(false);
    expect(servers.find((x) => x.name === name('dev-k8s'))).toMatchObject({ role: 'api' });
  });

  it('withholds what a report carries that is no typed shape, never refuses it, and serves the same on read (round 12)', async () => {
    const V = 'Fk12Secret987';
    const planted: { before?: unknown; after?: unknown; result: string }[] = [
      { after: { DB_PASSWORD: V }, result: 'set' },
      { after: { API_TOKEN: `tok${V}` }, result: 'set' },
      { after: { 'DB_PASS\u034fWORD': V }, result: 'set' },
      { before: { replicas: 1 }, after: { url: 'redis://:Secret123@cache:6379' }, result: 'set' },
      { result: `set; the DB password is now ${V}` },
      { result: `new pw ${V} applied` },
      { result: `mysql -uroot -p${V} -e 'select 1'` },
      { result: `mật khẩu db là ${V}` },
    ];
    const served: unknown[] = [];
    for (const report of planted) {
      const ordered = await order(member, name('dev-k8s'), 'status', {
        target: 'deployment/worker',
      });
      const id = (ordered.body.command as { id: string }).id;
      const base = `/api/projects/${projectId}/servers/commands/${id}`;
      const claim = await api(member, 'POST', `${base}/claim`, {});
      const res = await api(member, 'POST', `${base}/report`, {
        signature: claim.body.signature as string,
        ok: true,
        ...report,
      });
      expect(res.status, JSON.stringify(report)).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(V);
      expect(JSON.stringify(res.body)).not.toContain('Secret123');
      served.push(res.body.command);
    }
    expect(JSON.stringify(served[0])).toContain('[withheld: k8s status after, secret-named field]');
    expect(JSON.stringify(served[4])).toContain('[withheld: k8s status result, unknown shape]');
    const read = await api(member, 'GET', `/api/projects/${projectId}/servers/commands`);
    expect(JSON.stringify(read.body)).not.toContain(V);
    expect(JSON.stringify(read.body)).not.toContain('Secret123');
    const stored = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE project_id = ${projectId} AND ("before"::text LIKE '%Secret%' OR "after"::text LIKE '%Secret%' OR result LIKE '%Secret%')`,
    );
    expect(stored[0]?.n).toBe('0');
  });

  it('keeps a legal report readable', async () => {
    const ordered = await order(member, name('dev-k8s'), 'status', { target: 'deployment/worker' });
    const id = (ordered.body.command as { id: string }).id;
    const base = `/api/projects/${projectId}/servers/commands/${id}`;
    const claim = await api(member, 'POST', `${base}/claim`, {});
    const legal = {
      before: { replicas: 1, image: 'ghcr.io/acme/api:v1.2.2', DB_PASSWORD: 'secret://db-pass' },
      after: { replicas: 2, sha256: 'a'.repeat(64) },
      result: 'scaled to 2, exit 0, 3 workers ready',
    };
    const res = await api(member, 'POST', `${base}/report`, {
      signature: claim.body.signature as string,
      ok: true,
      ...legal,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.command).toMatchObject(legal);
  });

  it('keeps the outcome of a workload whose snapshot is over the size bound, withholding the long fields by name (ISS-2280 c91)', async () => {
    // catalog-lsm-worker-deploy-handle as its catalog-cnw neighbours read: one worker whose --queue
    // holds every platform's handle-deploy shards, four platforms where a neighbour holds one
    const queues = ['bigcommerce', 'shopify', 'magento', 'dodgeprint'].flatMap((p) =>
      [
        'update',
        'delete',
        'partial-update',
        'update-image',
        'update-name',
        'update-status',
        'update-custom-label',
        'insert',
        'update-attribute',
        'update-design',
        'update-variant',
        'update-price',
      ].flatMap((a) => [0, 1, 2, 3, 4].map((i) => `handle-deploy-${p}-${a}-${i}`)),
    );
    const image = 'registry.gitlab.com/sidcorp-it/canawan-api-reference:production';
    const argv = (queue: string) => [
      'php',
      'artisan',
      'queue:work',
      `--queue=${queue}`,
      '--tries=3',
      '--timeout=900',
    ];
    const deployHandle = (restarts: number) => ({
      replicas: 1,
      ready: 1,
      restarts,
      pods: 1,
      images: { worker: image },
      commands: { worker: argv(queues.join(',')) },
      generation: 41,
    });
    // a workload of one container per shard: no one string is long, the whole is
    const wide = (restarts: number) => ({
      ...deployHandle(restarts),
      images: Object.fromEntries(queues.map((q) => [q, image])),
      commands: Object.fromEntries(queues.map((q) => [q, argv(q)])),
    });
    expect(JSON.stringify(deployHandle(0)).length).toBeGreaterThan(8192);
    const target = 'deployment/catalog-lsm-worker-deploy-handle';
    const restarted = `${target} restarted; rollout complete. Restarts of the 1 pods that served before: 2. Restarts of the 1 pods serving now: 0`;
    for (const [action, report, snapshot] of [
      ['status', { after: deployHandle(0), result: `${target}: 1/1 ready, 0 restarts` }, 'one'],
      ['restart', { before: deployHandle(2), after: deployHandle(0), result: restarted }, 'one'],
      ['status', { after: wide(0), result: `${target}: 1/1 ready, 0 restarts` }, 'wide'],
    ] as const) {
      const ordered = await order(owner, name('dev-k8s'), action, { target });
      const id = (ordered.body.command as { id: string }).id;
      const base = `/api/projects/${projectId}/servers/commands/${id}`;
      if ((ordered.body.command as { state: string }).state !== 'approved') {
        expect((await api(owner, 'POST', `${base}/approve`, {})).status).toBe(200);
      }
      const claim = await api(member, 'POST', `${base}/claim`, {});
      const res = await api(member, 'POST', `${base}/report`, {
        signature: claim.body.signature as string,
        ok: true,
        ...report,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const command = res.body.command as Record<string, Record<string, unknown> | string | null>;
      expect(command).toMatchObject({ state: 'succeeded', result: report.result });
      const after = command.after as Record<string, unknown>;
      expect(after).toMatchObject({ replicas: 1, ready: 1, restarts: 0, generation: 41 });
      expect(JSON.stringify(after).length).toBeLessThanOrEqual(8192);
      expect(after.commands).toBe(`[withheld: k8s ${action} after.commands, too long]`);
      if (snapshot === 'one') expect(after.images).toEqual({ worker: image });
      if (action === 'restart') expect(command.before).toMatchObject({ restarts: 2 });
    }
  });
});
