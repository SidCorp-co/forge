// @direct-test-of packages/core/src/schedules/write-acts.ts
// @direct-test-of packages/core/src/schedules/service.ts
// @direct-test-of packages/core/src/schedules/routes.ts
// ISS-2328 (FB-1624): outside strict the master makes script schedules by that one act, no other kind.

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';
import { placedMasterToken } from '../helpers/support-master.js';

let projectId = '';
let ownerId = '';
let owner = '';
let masterId = '';
let master = '';
let member = '';

const tokenFor = async (userId: string, name: string) =>
  (await mintPat({ userId, name, projectIds: [projectId], permissions: ['*'] })).plaintext;

beforeEach(async () => {
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'owner');
  owner = await userToken(ownerId);
  masterId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, masterId, 'member');
  // a master act is the placed master session's alone (ISS-2095)
  master = await placedMasterToken(masterId, projectId);
  const memberId = (await createTestUser({ verified: true })).id;
  await addProjectMember(projectId, memberId, 'member');
  member = await tokenFor(memberId, 'cli');
}, 120_000);

const strict = () => declareControls(projectId, ownerId, { gates: { profile: 'strict' } });

const BODIES = {
  script: { kind: 'script', script: 'return 1;' },
  prompt: { kind: 'prompt', prompt: 'Daily security check.' },
  daily_review: { kind: 'daily_review' },
  cleanup: { kind: 'cleanup' },
  status_report: { kind: 'status_report', params: { recipients: [] } },
} as const;

const create = (token: string, kind: keyof typeof BODIES) =>
  api(token, 'POST', '/api/schedules', {
    projectId,
    name: `a ${kind} schedule`,
    cron: '30 7 * * *',
    enabled: false,
    ...BODIES[kind],
  });

// an admin's schedule, handed to `userId` to stand for one a master already owns
async function seeded(kind: 'script' | 'prompt', userId?: string): Promise<string> {
  const res = await create(owner, kind);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = String(res.body.id);
  if (userId) await db.execute(sql`UPDATE schedules SET owner_id = ${userId} WHERE id = ${id}`);
  return id;
}

const change = (token: string, id: string, patch: Record<string, unknown>) =>
  api(token, 'PUT', `/api/schedules/${id}`, patch);

function refusedNamingAdmin(res: { status: number; body: unknown }) {
  const said = JSON.stringify(res.body);
  expect(res.status, said).toBe(403);
  expect(said).toContain('PERMISSION_FORBIDDEN');
  expect(said).toContain('needs project.admin');
  expect(said).toContain('the admin role or a membership grant naming it');
  return said;
}

describe('creating a schedule (criteria 1 to 3)', () => {
  it("outside strict the master's credential creates a script schedule", async () => {
    const res = await create(master, 'script');

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ kind: 'script', ownerId: masterId });
  });

  it('under strict the master is refused naming project.admin and who holds it', async () => {
    await strict();

    expect(refusedNamingAdmin(await create(master, 'script'))).toContain('This project is strict');
  });

  it('a person holding the member role creates no script schedule', async () => {
    refusedNamingAdmin(await create(member, 'script'));
  });

  it.each(['prompt', 'daily_review', 'cleanup', 'status_report'] as const)(
    'outside strict the master is refused a %s schedule naming project.admin',
    async (kind) => {
      expect(refusedNamingAdmin(await create(master, kind))).toContain(
        `creating a ${kind} schedule`,
      );
    },
  );
});

describe('changing a schedule follows the same rule (criterion 4)', () => {
  it.each([{ kind: 'prompt', prompt: 'Act on what you find.' }, { kind: 'daily_review' }])(
    'the master cannot turn its own script schedule into a $kind one',
    async (patch) => {
      const id = await seeded('script', masterId);

      expect(refusedNamingAdmin(await change(master, id, patch))).toContain(
        `into a ${patch.kind} schedule`,
      );
      const [row] = (await db.execute(
        sql`SELECT kind FROM schedules WHERE id = ${id}`,
      )) as unknown as Array<{ kind: string }>;
      expect(row?.kind).toBe('script');
    },
  );

  it('the master changes and deletes its own script schedule', async () => {
    const id = await seeded('script', masterId);

    const res = await change(master, id, { cron: '0 8 * * *', kind: 'script' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await api(master, 'DELETE', `/api/schedules/${id}`)).status).toBe(204);
  });

  it('a schedule another account owns needs project.admin, to change or delete', async () => {
    const id = await seeded('script');

    refusedNamingAdmin(await change(master, id, { enabled: true }));
    refusedNamingAdmin(await api(master, 'DELETE', `/api/schedules/${id}`));
  });

  it('outside strict the master turns its own prompt schedule into a script one', async () => {
    const id = await seeded('prompt', masterId);

    const res = await change(master, id, { kind: 'script', script: 'return 1;' });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('under strict the master turns nothing into a script schedule', async () => {
    const id = await seeded('prompt', masterId);
    await strict();

    refusedNamingAdmin(await change(master, id, { kind: 'script', script: 'return 1;' }));
  });
});

const OPS = {
  program: '/home/dev/.local/bin/forge-ops',
  secrets: [{ env: 'OPS_TOKEN', secret: 'secret://integration/ops-token' }],
  calls: [{ name: 'status', tool: 'status' }],
};

const withOps = (token: string) =>
  api(token, 'POST', '/api/schedules', {
    projectId,
    name: 'a read with a credential',
    cron: '30 7 * * *',
    enabled: false,
    ...BODIES.script,
    ops: OPS,
  });

const stored = async () =>
  (await db.execute(
    sql`SELECT ops FROM schedules WHERE project_id = ${projectId}`,
  )) as unknown as Array<{ ops: unknown }>;

function refusedNamingSecret(res: { status: number; body: unknown }) {
  const said = refusedNamingAdmin(res);
  expect(said).toContain('naming project secrets in ops.secrets');
  expect(said).toContain('secret://integration/ops-token');
}

describe('naming project secrets takes project.admin, never the master act', () => {
  it('a master create naming ops.secrets is refused by name and writes nothing', async () => {
    refusedNamingSecret(await withOps(master));
    expect(await stored()).toEqual([]);
  });

  it('a master change naming ops.secrets is refused by name and writes nothing', async () => {
    const id = await seeded('script', masterId);

    refusedNamingSecret(await change(master, id, { ops: OPS }));
    expect(await stored()).toEqual([{ ops: null }]);
  });

  it('a project.admin caller names ops.secrets as before', async () => {
    const res = await withOps(owner);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ ops: { secrets: OPS.secrets } });
  });
});
