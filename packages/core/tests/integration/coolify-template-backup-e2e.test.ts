/**
 * ISS-2427 (REQ-168): a project agent, over HTTP against a throwaway Postgres and a stand-in Coolify,
 * templates and binds an application, sets its health check and rolling replace, schedules, runs and
 * reads a bound database's backups, and restores one run into a scratch database. Each act passes the
 * tier policy and is recorded as a production act with who, which token and which resource; anything
 * outside the binding is refused by name with nothing sent to Coolify.
 *
 * @direct-test-of packages/core/src/integration-door/coolify-resource-routes.ts
 * @direct-test-of packages/core/src/release-batch/coolify-templates.ts
 * @direct-test-of packages/core/src/release-batch/coolify-backups.ts
 * @direct-test-of packages/core/src/integrations/deploy/coolify/resource-client.ts
 * @direct-test-of packages/core/src/integrations/deploy/coolify/binding-target.ts
 * @direct-test-of packages/core/src/project-config/binding-target-codec.ts
 * @direct-test-of packages/core/src/project-config/tiers.ts
 */

import { randomUUID } from 'node:crypto';
import type { Server, ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import {
  apps,
  CRM,
  calls,
  DEST,
  FAR_SCRATCH,
  PG,
  SCRATCH,
  SPARE,
  SRV,
  STRANGER_APP,
  STRANGER_DB,
  standIn,
  startCoolifyStandIn,
} from '../helpers/coolify-resource-stand-in.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { registerAllIntegrations } from '../helpers/release-world.js';
import { placedMasterToken } from '../helpers/support-master.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

let coolify: Server | null = null;
let coolifyUrl = '';

let masterToken = '';
let heldMasterToken = '';
let masterId = '';
let project = '';
let held = '';
let bindingId = '';

async function boundProject(
  ownerId: string,
  agentId: string,
): Promise<{ id: string; binding: string }> {
  const { id } = await createTestProject(ownerId);
  await addProjectMember(id, ownerId, 'admin');
  await addProjectMember(id, agentId, 'admin');
  const { createConnection } = await import('../../src/integrations/index.js');
  const connection = await createConnection({
    ownerType: 'user',
    ownerId,
    provider: 'coolify',
    config: { baseUrl: coolifyUrl },
    secrets: { apiToken: 'stub-token-not-a-secret' },
  });
  const binding = randomUUID();
  const config = {
    targets: [{ id: 'crm', label: 'crm', resourceUuid: CRM }],
    databases: [
      { label: 'main', resourceUuid: PG },
      { label: 'spare', resourceUuid: SPARE },
      { label: 'scratch', resourceUuid: SCRATCH, scratch: true },
      { label: 'far-scratch', resourceUuid: FAR_SCRATCH, scratch: true },
    ],
  };
  await rows(sql`
    INSERT INTO integration_bindings (id, connection_id, project_id, provider, role, active, config)
    VALUES (${binding}, ${connection.id}, ${id}, 'coolify', 'deploy', true, ${JSON.stringify(config)}::jsonb)`);
  return { id, binding };
}

beforeAll(async () => {
  testEnv();
  ({ server: coolify, url: coolifyUrl } = await startCoolifyStandIn());

  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();

  const owner = await createTestUser({ verified: true });
  await userToken(owner.id);
  const agent = await createTestUser({ verified: true });
  masterId = agent.id;
  ({ id: project, binding: bindingId } = await boundProject(owner.id, agent.id));
  masterToken = await placedMasterToken(agent.id, project);
  ({ id: held } = await boundProject(owner.id, agent.id));
  await seedTierPolicy(held, {
    allows: { production: { configure: 'approval', write: 'approval' } },
  });
  heldMasterToken = await placedMasterToken(agent.id, held);
}, 120_000);

afterAll(async () => {
  await closeWorld();
  await new Promise<void>((done) => (coolify ? coolify.close(() => done()) : done()));
});

beforeEach(() => {
  calls.length = 0;
  standIn.hostile = null;
  standIn.conflictOn = null;
  apps.set(CRM, {
    name: 'crm',
    build_pack: 'dockerfile',
    fqdn: 'https://crm.example.com',
    health_check_enabled: false,
    is_consistent_container_name_enabled: true,
    ports_mappings: '',
  });
  apps.set(STRANGER_APP, { name: 'theirs' });
});

/** The door's answer as a Doc, the shape every assertion here reads. */
const call = async (token: string, method: 'GET' | 'POST' | 'PATCH', path: string, body?: Doc) => {
  const res = await api(token, method, path, body);
  return { status: res.status, body: res.body as Doc };
};
const base = (p: string) => `/api/projects/${p}/integrations/coolify`;
const codes = (res: { body: Doc }): string[] =>
  (res.body.error?.refusals ?? []).map((r: Doc) => r.code);
const writes = () => calls.filter((c) => c.method !== 'GET');
const acts = (p: string) =>
  rows<{
    actor_id: string;
    agency: string;
    token_id: string | null;
    act: string;
    door: string;
    resource_kind: string;
    resource_name: string;
    detail: Doc;
  }>(sql`
    SELECT actor_id::text, agency, token_id::text, act, door, resource_kind, resource_name, detail
      FROM production_acts WHERE project_id = ${p} ORDER BY at, id`);

const HEALTH = { enabled: true, path: '/health', port: 3000, intervalSeconds: 10 };

describe('an application made from the bound one (c1) and its settings (c2)', () => {
  it('clones the bound target onto its server, gives it its own domains and health check, and binds it', async () => {
    const res = await call(masterToken, 'POST', `${base(project)}/applications/templated`, {
      name: 'crm-blue',
      domains: ['https://blue.crm.example.com'],
      server: SRV.name,
      healthCheck: HEALTH,
      rolling: { drainSeconds: 10 },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const made = res.body.application.uuid as string;
    expect(calls.find((c) => c.path === `/api/v1/applications/${CRM}/clone`)?.body).toEqual({
      destination_uuid: DEST,
      name: 'crm-blue',
      clone_volumes: false,
    });
    const patch = calls.find(
      (c) => c.method === 'PATCH' && c.path === `/api/v1/applications/${made}`,
    )?.body;
    expect(patch).toMatchObject({
      domains: 'https://blue.crm.example.com',
      health_check_enabled: true,
      health_check_path: '/health',
      health_check_port: '3000',
      rolling_update_drain_seconds: 10,
      is_consistent_container_name_enabled: false,
    });
    expect(res.body.rolling).toEqual({
      drainSeconds: 10,
      stopGraceSeconds: null,
      ready: true,
      blockers: [],
    });
    expect(res.body.application.templatedFrom).toEqual({ label: 'crm', resourceUuid: CRM });

    const listed = await call(masterToken, 'GET', base(project));
    expect(listed.body.integrations[0].targets.map((t: Doc) => t.resourceUuid)).toEqual([
      CRM,
      made,
    ]);
    expect(listed.body.integrations[0].databases.map((d: Doc) => d.label)).toEqual([
      'main',
      'spare',
      'scratch',
      'far-scratch',
    ]);

    const [act] = (await acts(project)).filter((a) => a.door === 'coolify.application.template');
    expect(act).toMatchObject({
      actor_id: masterId,
      agency: 'agent',
      act: 'configure',
      resource_kind: 'application',
      resource_name: 'crm-blue',
    });
    expect(act?.token_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sets a bound application health check and rolling replace and reads what still blocks it', async () => {
    apps.set(CRM, { ...apps.get(CRM), ports_mappings: '8080:3000' });
    const res = await call(masterToken, 'PATCH', `${base(project)}/settings`, {
      resourceUuid: CRM,
      healthCheck: HEALTH,
      rolling: { drainSeconds: 5, stopGraceSeconds: 30 },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.healthCheck).toMatchObject({ enabled: true, path: '/health', port: '3000' });
    expect(res.body.rolling).toEqual({
      drainSeconds: 5,
      stopGraceSeconds: 30,
      ready: false,
      blockers: ['host ports are mapped (8080:3000)'],
    });
    const read = await call(masterToken, 'GET', `${base(project)}/settings?resourceUuid=${CRM}`);
    expect(read.body.rolling.blockers).toEqual(['host ports are mapped (8080:3000)']);
    expect(
      (await acts(project)).some(
        (a) => a.door === 'coolify.application.settings' && a.resource_name === 'crm',
      ),
    ).toBe(true);
  });

  it("reads drain, stop grace and a fixed container name from Coolify's settings relation", async () => {
    const health = await call(masterToken, 'PATCH', `${base(project)}/settings`, {
      resourceUuid: CRM,
      healthCheck: HEALTH,
    });
    expect(health.status, JSON.stringify(health.body)).toBe(200);
    expect(health.body.rolling).toMatchObject({
      ready: false,
      blockers: ['a consistent container name is on'],
    });
    const rolled = await call(masterToken, 'PATCH', `${base(project)}/settings`, {
      resourceUuid: CRM,
      rolling: { drainSeconds: 5, stopGraceSeconds: 30 },
    });
    expect(rolled.body.rolling).toEqual({
      drainSeconds: 5,
      stopGraceSeconds: 30,
      ready: true,
      blockers: [],
    });
    calls.length = 0;
    const over = await call(masterToken, 'PATCH', `${base(project)}/settings`, {
      resourceUuid: CRM,
      rolling: { drainSeconds: 301 },
    });
    expect(over.status).toBe(400);
    expect(writes()).toEqual([]);
    apps.set(CRM, { ...apps.get(CRM), flat: true });
    const unsure = await call(masterToken, 'GET', `${base(project)}/settings?resourceUuid=${CRM}`);
    expect(unsure.body.rolling.ready).toBe(false);
    expect(unsure.body.rolling.blockers).toEqual([
      "Coolify answered no settings for it, so a consistent container name can't be ruled out",
    ]);
  });

  it('records the template act and names the made application when a later step of it fails', async () => {
    const made = `clone${String(standIn.seq + 1).padStart(19, '0')}`;
    standIn.conflictOn = made;
    const before = (await acts(project)).length;
    const res = await call(masterToken, 'POST', `${base(project)}/applications/templated`, {
      from: CRM,
      name: 'crm-conflict',
      domains: ['https://taken.example.com'],
    });
    expect(codes(res), JSON.stringify(res.body)).toEqual(['COOLIFY_TEMPLATE_UNFINISHED']);
    expect(res.body.detail).toContain(made);
    expect(res.body.detail).toContain('HTTP 409');
    const listed = await call(masterToken, 'GET', base(project));
    expect(listed.body.integrations[0].targets.map((t: Doc) => t.resourceUuid)).toContain(made);
    const recorded = (await acts(project)).slice(before);
    expect(recorded.map((a) => [a.door, a.resource_name])).toEqual([
      ['coolify.application.template', 'crm-conflict'],
    ]);
  });

  it('refuses a template, a settings target or a server outside the binding by name, sending Coolify nothing', async () => {
    const stranger = await call(masterToken, 'POST', `${base(project)}/applications/templated`, {
      from: STRANGER_APP,
      name: 'x',
      domains: ['https://x.example.com'],
    });
    expect(codes(stranger)).toEqual(['COOLIFY_APPLICATION_NOT_BOUND']);
    const settings = await call(masterToken, 'PATCH', `${base(project)}/settings`, {
      resourceUuid: STRANGER_APP,
      healthCheck: HEALTH,
    });
    expect(codes(settings)).toEqual(['COOLIFY_APPLICATION_NOT_BOUND']);
    const server = await call(masterToken, 'POST', `${base(project)}/applications/templated`, {
      from: CRM,
      name: 'y',
      domains: ['https://y.example.com'],
      server: 'srv-two',
    });
    expect(codes(server)).toEqual(['COOLIFY_SERVER_NOT_BOUND']);
    expect(writes()).toEqual([]);
  });
});

describe('a settings read Coolify answers badly never takes core down (debt e08603cb)', () => {
  const read = () => call(masterToken, 'GET', `${base(project)}/settings?resourceUuid=${CRM}`);
  const answers = {
    'a body that is not JSON': (res: ServerResponse) => {
      res.setHeader('content-type', 'application/json');
      res.end('<html>502 Bad Gateway</html>');
    },
    'a body cut off mid-answer': (res: ServerResponse) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100000' });
      res.write('{"uuid":"crm","settings":{');
      setTimeout(() => res.destroy(), 20);
    },
    'a 24 MB answer': (res: ServerResponse) => {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({ uuid: CRM, dockerfile: 'x'.repeat(24 * 1024 * 1024), settings: {} }),
      );
    },
    'a dropped connection': (res: ServerResponse) => {
      res.socket?.destroy();
    },
  };
  for (const [what, send] of Object.entries(answers)) {
    it(`answers ${what} and keeps serving`, async () => {
      standIn.hostile = (path, res) => {
        if (path !== `/api/v1/applications/${CRM}`) return false;
        send(res);
        return true;
      };
      const bad = await read();
      standIn.hostile = null;
      expect(bad.status, JSON.stringify(bad.body)).toBeGreaterThanOrEqual(200);
      expect((await read()).status).toBe(200);
    });
  }
});

describe("a bound database's backups (c3) and a restore into scratch (c4)", () => {
  it('schedules a backup, runs it, reads the run, restores it into the scratch database and reads the result', async () => {
    const created = await call(masterToken, 'POST', `${base(project)}/backups`, {
      database: 'main',
      frequency: 'daily',
      keepLocally: { amount: 7 },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const backup = created.body.backup.uuid as string;
    expect(
      calls.find((c) => c.method === 'POST' && c.path === `/api/v1/databases/${PG}/backups`)?.body,
    ).toEqual({ frequency: 'daily', enabled: true, database_backup_retention_amount_locally: 7 });

    const listed = await call(masterToken, 'GET', `${base(project)}/backups?database=main`);
    expect(listed.body.backups.map((b: Doc) => b.uuid)).toEqual([backup]);

    const ran = await call(masterToken, 'POST', `${base(project)}/backups/${backup}/run`, {
      database: PG,
    });
    expect([ran.status, ran.body.queued]).toEqual([200, true]);
    const runs = await call(
      masterToken,
      'GET',
      `${base(project)}/backups/${backup}/runs?database=main`,
    );
    const [run] = runs.body.runs;
    expect(run).toMatchObject({ status: 'success', size: 2048 });

    const restored = await call(masterToken, 'POST', `${base(project)}/restores`, {
      database: 'main',
      backup,
      run: run.uuid,
      into: 'scratch',
      postgresDatabase: 'restore_check',
      createDatabase: true,
    });
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/imports'))).toEqual({
      method: 'POST',
      path: `/api/v1/databases/${SCRATCH}/imports`,
      body: {
        source: 'server',
        path: run.filename,
        postgres_database: 'restore_check',
        create_database: true,
      },
    });
    const status = await call(
      masterToken,
      'GET',
      `${base(project)}/restores/${restored.body.activityId}?into=scratch`,
    );
    expect(status.body).toMatchObject({ status: 'finished', exitCode: 0, succeeded: true });

    const everything = JSON.stringify([
      created.body,
      listed.body,
      runs.body,
      restored.body,
      status.body,
    ]);
    for (const planted of ['planted-pg-password', 'planted-run-output', 'planted-import-output']) {
      expect(everything).not.toContain(planted);
    }
    const recorded = (await acts(project)).filter((a) => a.door.startsWith('coolify.backup.'));
    expect(recorded.map((a) => [a.door, a.act, a.resource_kind, a.resource_name])).toEqual([
      ['coolify.backup.create', 'configure', 'database', 'main'],
      ['coolify.backup.run', 'write', 'database', 'main'],
      ['coolify.backup.restore', 'write', 'database', 'scratch'],
    ]);
  });

  it('never restores into the source, an unmarked database or one on another server, and refuses an unbound database', async () => {
    const created = await call(masterToken, 'POST', `${base(project)}/backups`, {
      database: 'main',
      frequency: 'hourly',
      runNow: true,
    });
    const backup = created.body.backup.uuid as string;
    await call(masterToken, 'POST', `${base(project)}/backups/${backup}/run`, { database: 'main' });
    const runs = await call(
      masterToken,
      'GET',
      `${base(project)}/backups/${backup}/runs?database=main`,
    );
    const run = runs.body.runs[0].uuid as string;
    calls.length = 0;
    const restore = (into: string) =>
      call(masterToken, 'POST', `${base(project)}/restores`, {
        database: 'main',
        backup,
        run,
        into,
      });
    expect(codes(await restore('main'))).toEqual(['COOLIFY_RESTORE_NOT_SCRATCH']);
    expect(codes(await restore('spare'))).toEqual(['COOLIFY_RESTORE_NOT_SCRATCH']);
    expect(codes(await restore('far-scratch'))).toEqual(['COOLIFY_RESTORE_ACROSS_SERVERS']);
    expect(codes(await restore(STRANGER_DB))).toEqual(['COOLIFY_DATABASE_NOT_BOUND']);
    expect(
      codes(
        await call(masterToken, 'POST', `${base(project)}/restores`, {
          database: 'main',
          backup,
          run: 'ex-none',
          into: 'scratch',
        }),
      ),
    ).toEqual(['COOLIFY_BACKUP_RUN_UNKNOWN']);
    expect(
      codes(
        await call(masterToken, 'POST', `${base(project)}/backups`, {
          database: STRANGER_DB,
          frequency: 'daily',
        }),
      ),
    ).toEqual(['COOLIFY_DATABASE_NOT_BOUND']);
    expect(
      codes(
        await call(masterToken, 'POST', `${base(project)}/backups/bk-none/run`, {
          database: 'main',
        }),
      ),
    ).toEqual(['COOLIFY_BACKUP_UNKNOWN']);
    expect(writes()).toEqual([]);
  });
});

describe('the tier policy (c5)', () => {
  it('holds every act where the project policy holds production writes, sending Coolify nothing and recording nothing', async () => {
    const answers = [
      await call(heldMasterToken, 'POST', `${base(held)}/applications/templated`, {
        name: 'z',
        domains: ['https://z.example.com'],
      }),
      await call(heldMasterToken, 'PATCH', `${base(held)}/settings`, { healthCheck: HEALTH }),
      await call(heldMasterToken, 'POST', `${base(held)}/backups`, {
        database: 'main',
        frequency: 'daily',
      }),
    ];
    expect(answers.map(codes)).toEqual([
      ['TIER_ACT_EXCEEDS'],
      ['TIER_ACT_EXCEEDS'],
      ['TIER_ACT_EXCEEDS'],
    ]);
    expect(writes()).toEqual([]);
    expect(await acts(held)).toEqual([]);
    void bindingId;
  });
});
