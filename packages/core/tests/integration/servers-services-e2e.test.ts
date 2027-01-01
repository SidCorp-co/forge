/**
 * Services of a machine (ISS-1847, REQ-126 BC-29), through the app against real Postgres: one machine
 * is shared by several projects, each owning its own services on it; a command is ordered for a
 * service and runs only if the service is the commander's project's, a foreign service is refused
 * naming service, machine and project, and prod waits for servers.approve where the policy holds it. A machine declared
 * before services existed keeps its row and gains one service for its project.
 *
 * @direct-test-of packages/core/src/servers/service.ts
 * @direct-test-of packages/core/src/servers/read.ts
 * @direct-test-of packages/core/src/servers/rules.ts
 * @direct-test-of packages/core/src/servers/routes.ts
 * @direct-test-of packages/core/src/db/schema-servers.ts
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let apiProject: string;
let webProject: string;
let strangerProject: string;
let apiOwner: string;
let webMember: string;
let webOwner: string;
let strangerMember: string;
let apiMemberId: string;

const shared = () => name('shared-k8s');
const order = (token: string, project: string, body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${project}/servers/commands`, {
    params: { target: 'deployment/api' },
    ...body,
  });
const services = (token: string, project: string, server: string) =>
  api(token, 'GET', `/api/projects/${project}/servers`).then((r) =>
    (
      (
        r.body.servers as { name: string; services: { name: string; projectSlug: string }[] }[]
      ).find((s) => s.name === server)?.services ?? []
    ).map((s) => s.name),
  );

beforeAll(async () => {
  const a = await createTestUser({ verified: true });
  const w = await createTestUser({ verified: true });
  const m = await createTestUser({ verified: true });
  const x = await createTestUser({ verified: true });
  apiProject = (await createTestProject(a.id)).id;
  webProject = (await createTestProject(w.id)).id;
  strangerProject = (await createTestProject(x.id)).id;
  await addProjectMember(webProject, m.id, 'member');
  await addProjectMember(strangerProject, x.id, 'member');
  apiMemberId = a.id;
  apiOwner = await userToken(a.id);
  webOwner = await userToken(w.id);
  webMember = await userToken(m.id);
  strangerMember = await userToken(x.id);
  const declared = await api(apiOwner, 'POST', `/api/projects/${apiProject}/servers`, {
    name: shared(),
    role: 'cluster',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'prod',
  });
  expect(declared.status, JSON.stringify(declared.body)).toBe(201);
  await api(apiOwner, 'POST', `/api/projects/${apiProject}/servers`, {
    name: name('api-own'),
    role: 'api',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
  // the web project declares a machine of its own so it is not "undeclared"
  await api(webOwner, 'POST', `/api/projects/${webProject}/servers`, {
    name: name('web-own'),
    role: 'web',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
  // a stranger project with a machine, so that it too is declared
  await api(strangerMember, 'POST', `/api/projects/${strangerProject}/servers`, {
    name: name('stranger'),
    role: 'x',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
}, 120_000);

describe('a machine starts with one service and gains more, each owned by one project', () => {
  it('a declared machine carries one service of its own name for the declaring project', async () => {
    expect(await services(apiOwner, apiProject, shared())).toEqual([shared()]);
  });

  it('only the responsible project admin attaches a service, to an existing project, once per name', async () => {
    const url = `/api/projects/${apiProject}/servers/${shared()}/services`;
    const body = { name: 'web', projectId: webProject };
    expect((await api(webMember, 'POST', url, body)).status).toBeGreaterThanOrEqual(403);
    const ok = await api(apiOwner, 'POST', url, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const twice = await api(apiOwner, 'POST', url, { ...body, projectId: apiProject });
    expect(twice.status).toBe(409);
    expect(JSON.stringify(twice.body)).toContain('SERVER_SERVICE_NAME_TAKEN');
    const ghost = await api(apiOwner, 'POST', url, { name: 'ghost', projectId: randomUUID() });
    expect(JSON.stringify(ghost.body)).toContain('SERVER_SERVICE_PROJECT_UNKNOWN');
  });

  it('the responsible project reads every service; another project reads its own only', async () => {
    expect((await services(apiOwner, apiProject, shared())).sort()).toEqual(
      [shared(), 'web'].sort(),
    );
    expect(await services(webOwner, webProject, shared())).toEqual(['web']);
  });
});

describe('a command runs only on the commander’s own service (BC-29)', () => {
  it('the web project commands the shared machine through its one service, without naming it', async () => {
    const res = await order(webMember, webProject, { server: shared(), action: 'status' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.command).toMatchObject({ server: shared(), service: 'web', state: 'approved' });
  });

  it('a foreign service is refused naming the service, the machine and the project', async () => {
    const res = await order(webMember, webProject, {
      server: shared(),
      service: shared(),
      action: 'status',
    });
    expect(res.status).toBe(403);
    const text = JSON.stringify(res.body);
    expect(text).toContain('SERVER_SERVICE_OF_OTHER_PROJECT');
    expect(text).toContain(`service ${shared()}`);
    expect(text).toContain(`machine ${shared()}`);
    const slugs = await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${apiProject}`,
    );
    expect(text).toContain(slugs[0]?.slug ?? 'missing');
    const stored = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE project_id = ${webProject} AND service_name = ${shared()}`,
    );
    expect(stored[0]?.n).toBe('0');
  });

  it('a project with no service on the machine is refused naming the machine and its owner; an unknown service by name', async () => {
    const no = await order(strangerMember, strangerProject, { server: shared(), action: 'status' });
    expect(no.status).toBe(403);
    expect(JSON.stringify(no.body)).toContain('SERVER_OF_OTHER_PROJECT');
    const unknown = await order(webMember, webProject, {
      server: shared(),
      service: 'nope',
      action: 'status',
    });
    expect(JSON.stringify(unknown.body)).toContain('SERVER_SERVICE_UNKNOWN');
  });

  it('prod still waits for servers.approve where the project holds a write, and the history row names the service', async () => {
    await seedTierPolicy(webProject, { allows: { production: { write: 'approval' } } });
    const res = await order(webMember, webProject, { server: shared(), action: 'restart' });
    expect(res.body.command).toMatchObject({ state: 'waiting_approval', service: 'web' });
    const history = await api(
      webMember,
      'GET',
      `/api/projects/${webProject}/servers/commands?server=${shared()}`,
    );
    expect((history.body.commands as { service: string }[]).map((c) => c.service)).toContain('web');
  });

  it('with several services of its own on one machine the project must name one', async () => {
    await api(apiOwner, 'POST', `/api/projects/${apiProject}/servers/${shared()}/services`, {
      name: 'web-two',
      projectId: webProject,
    });
    const res = await order(webMember, webProject, { server: shared(), action: 'status' });
    expect(JSON.stringify(res.body)).toContain('SERVER_SERVICE_REQUIRED');
    expect(JSON.stringify(res.body)).toContain('web-two');
    const named = await order(webMember, webProject, {
      server: shared(),
      service: 'web-two',
      action: 'status',
    });
    expect(named.status).toBe(201);
  });

  it('the responsible project with no service of its own on the machine commands nothing there', async () => {
    await api(
      apiOwner,
      'DELETE',
      `/api/projects/${apiProject}/servers/${shared()}/services/${shared()}`,
    );
    const res = await order(apiOwner, apiProject, { server: shared(), action: 'status' });
    expect(JSON.stringify(res.body)).toContain('SERVER_SERVICE_UNKNOWN');
    expect(JSON.stringify(res.body)).toContain('owns no service');
    expect(apiMemberId).toBeTruthy();
  });
});

describe("a machine's history is every command run on it, for its responsible project (BC-15)", () => {
  it('the responsible project reads what service owners ran there; a service owner reads its own; a stranger none', async () => {
    const read = (token: string, project: string) =>
      api(token, 'GET', `/api/projects/${project}/servers/commands?server=${shared()}`).then(
        (r) => r.body.commands as { projectId: string }[],
      );
    const mine = await read(apiOwner, apiProject);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((c) => c.projectId === webProject)).toBe(true);
    const theirs = await read(webMember, webProject);
    expect(theirs.map((c) => c.projectId)).toEqual(mine.map((c) => c.projectId));
    expect(await read(strangerMember, strangerProject)).toEqual([]);
  });
});

describe('a project responsible for a machine but owning no service on it is still a declared project (BC-3, BC-30)', () => {
  it('refuses a foreign service naming service, machine and owner, an unknown machine by name, and never says it declared no server', async () => {
    const lone = await createTestUser({ verified: true });
    const loneProject = (await createTestProject(lone.id)).id;
    const loneToken = await userToken(lone.id);
    const machine = name('lone-k8s');
    const declared = await api(loneToken, 'POST', `/api/projects/${loneProject}/servers`, {
      name: machine,
      role: 'cluster',
      kind: 'k8s',
      mode: 'direct_key',
      environment: 'dev',
    });
    expect(declared.status, JSON.stringify(declared.body)).toBe(201);
    const url = `/api/projects/${loneProject}/servers/${machine}/services`;
    const attach = await api(loneToken, 'POST', url, { name: 'web', projectId: webProject });
    expect(attach.status, JSON.stringify(attach.body)).toBe(201);
    await api(loneToken, 'DELETE', `${url}/${machine}`);

    const foreign = await order(loneToken, loneProject, {
      server: machine,
      service: 'web',
      action: 'status',
    });
    expect(foreign.status).toBe(403);
    const text = JSON.stringify(foreign.body);
    expect(text).toContain('SERVER_SERVICE_OF_OTHER_PROJECT');
    expect(text).toContain('service web');
    expect(text).toContain(`machine ${machine}`);
    expect(text).not.toContain('declared no server');

    const ghost = await order(loneToken, loneProject, { server: name('ghost'), action: 'status' });
    expect(JSON.stringify(ghost.body)).toContain('SERVER_UNKNOWN');
    expect(JSON.stringify(ghost.body)).toContain(name('ghost'));
    expect(JSON.stringify(ghost.body)).not.toContain('declared no server');

    const none = await order(loneToken, loneProject, { server: machine, action: 'status' });
    expect(JSON.stringify(none.body)).toContain('owns no service');
  });
});

describe('responsibility for one machine is not ownership of another (ISS-1884, BC-2, BC-3)', () => {
  it("a responsible project with no service is refused another project's machine naming machine and owner, a project with nothing declared names the rule, and the service owner succeeds", async () => {
    const lone = await createTestUser({ verified: true });
    const loneProject = (await createTestProject(lone.id)).id;
    const loneToken = await userToken(lone.id);
    const declared = await api(loneToken, 'POST', `/api/projects/${loneProject}/servers`, {
      name: name('resp-k8s'),
      role: 'cluster',
      kind: 'k8s',
      mode: 'direct_key',
      environment: 'dev',
    });
    expect(declared.status, JSON.stringify(declared.body)).toBe(201);
    await api(
      loneToken,
      'DELETE',
      `/api/projects/${loneProject}/servers/${name('resp-k8s')}/services/${name('resp-k8s')}`,
    );

    const foreign = await order(loneToken, loneProject, { server: shared(), action: 'status' });
    expect(foreign.status).toBe(403);
    const text = JSON.stringify(foreign.body);
    expect(text).toContain('SERVER_OF_OTHER_PROJECT');
    expect(text).toContain(shared());
    const [owner] = await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${apiProject}`,
    );
    expect(text).toContain(owner?.slug ?? 'missing');
    expect(text).not.toContain('declared no server');

    const nothing = await createTestUser({ verified: true });
    const nothingProject = (await createTestProject(nothing.id)).id;
    const none = await order(await userToken(nothing.id), nothingProject, {
      server: shared(),
      action: 'status',
    });
    expect(JSON.stringify(none.body)).toContain('SERVER_PROJECT_UNDECLARED');
    expect(JSON.stringify(none.body)).toContain('declared no server');

    const own = await order(webMember, webProject, {
      server: shared(),
      service: 'web',
      action: 'status',
    });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
  });
});

describe('a k8s machine declares how its agent reaches the cluster (mode is data on the machine)', () => {
  const declare = (body: Record<string, unknown>) =>
    api(apiOwner, 'POST', `/api/projects/${apiProject}/servers`, {
      role: 'x',
      environment: 'dev',
      ...body,
    });

  it('a k8s machine without a mode, and a mode on any other kind, are refused by name', async () => {
    const bare = await declare({ name: name('nomode'), kind: 'k8s' });
    expect(bare.status).toBe(422);
    expect(JSON.stringify(bare.body)).toContain('SERVER_K8S_MODE_REQUIRED');
    const wrong = await declare({ name: name('hostmode'), kind: 'host', mode: 'direct_key' });
    expect(JSON.stringify(wrong.body)).toContain('SERVER_MODE_NOT_K8S');
    const stray = await declare({ name: name('badmode'), kind: 'k8s', mode: 'tunnel' });
    expect(stray.status).toBeGreaterThanOrEqual(400);
  });

  it('is read on the machine, changes by update, and leaving k8s must drop it', async () => {
    const made = await declare({ name: name('cluster-a'), kind: 'k8s', mode: 'in_cluster' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((made.body.server as { mode: string }).mode).toBe('in_cluster');
    const patch = (body: Record<string, unknown>) =>
      api(apiOwner, 'PATCH', `/api/projects/${apiProject}/servers/${name('cluster-a')}`, body);
    const flipped = await patch({ mode: 'direct_key' });
    expect((flipped.body.server as { mode: string }).mode).toBe('direct_key');
    const left = await patch({ kind: 'docker' });
    expect(JSON.stringify(left.body)).toContain('SERVER_MODE_NOT_K8S');
    const cleared = await patch({ kind: 'docker', mode: null });
    expect((cleared.body.server as { mode: unknown }).mode).toBeNull();
    const back = await patch({ kind: 'k8s' });
    expect(JSON.stringify(back.body)).toContain('SERVER_K8S_MODE_REQUIRED');
  });
});

describe('parity with the tool Forge replaces (BC-10)', () => {
  const parity = (token: string, project: string, targets: unknown) =>
    api(token, 'POST', `/api/projects/${project}/servers/parity`, { targets });

  it('answers per target what carries it and what does not, and writes nothing', async () => {
    const made = await api(apiOwner, 'POST', `/api/projects/${apiProject}/servers`, {
      name: name('parity-m'),
      role: 'x',
      kind: 'k8s',
      mode: 'direct_key',
      environment: 'prod',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const res = await parity(apiOwner, apiProject, [
      {
        name: name('parity-m'),
        kind: 'k8s',
        commands: { shell: true, restart: true, deploy: 'yes' },
      },
      { name: name('not-declared'), kind: 'k8s', commands: {} },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as {
      complete: boolean;
      targets: { target: string; covered: unknown[]; gaps: string[] }[];
    };
    expect(body.complete).toBe(false);
    expect(body.targets[0]?.covered.length, JSON.stringify(res.body)).toBeGreaterThan(0);
    expect(body.targets[0]?.gaps).toEqual([]);
    expect(body.targets[1]?.gaps[0]).toContain('no declared service carries target');
  });

  it('refuses a body with an access block, and a reader without servers.read', async () => {
    const stray = await api(apiOwner, 'POST', `/api/projects/${apiProject}/servers/parity`, {
      targets: [{ name: 'x', kind: 'k8s', commands: {}, access: { key: 'k' } }],
    });
    expect(stray.status).toBeGreaterThanOrEqual(400);
    const out = await parity(strangerMember, apiProject, [
      { name: 'x', kind: 'k8s', commands: {} },
    ]);
    expect(out.status).toBeGreaterThanOrEqual(400);
  });
});

describe('a machine declared before services existed keeps its row and gains a service (migration)', () => {
  it('the backfill gives each service-less machine one service of its own name and project, and is repeatable', async () => {
    const legacy = name('legacy');
    await rows(
      sql`INSERT INTO servers (project_id, name, role, kind, environment) VALUES (${apiProject}, ${legacy}, 'old', 'docker', 'dev')`,
    );
    const migration = readFileSync(
      new URL(
        '../../drizzle/migrations/0728_a_machine_has_services_and_each_service_belongs_to_one_project.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const steps = migration.split('--> statement-breakpoint').map((s) => s.trim());
    const backfill = steps.filter(
      (s) => s.startsWith('INSERT INTO "server_services"') || s.startsWith('DO $$\nDECLARE'),
    );
    expect(backfill).toHaveLength(2);
    for (const step of [...backfill, ...backfill]) await rows(sql.raw(step));
    const after = await rows<{ name: string; project_id: string }>(
      sql`SELECT v.name, v.project_id FROM server_services v JOIN servers s ON s.id = v.server_id WHERE s.name = ${legacy}`,
    );
    expect(after).toEqual([{ name: legacy, project_id: apiProject }]);
  });
});
