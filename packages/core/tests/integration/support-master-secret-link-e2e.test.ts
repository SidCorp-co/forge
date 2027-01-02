import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
  process.env.CORS_ORIGINS ??= 'http://web.forge.test';
});

import { randomUUID } from 'node:crypto';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { app } from '../../src/index.js';
import { api, patToken } from '../helpers/api.js';
import { createTestDevice, createTestProject, rows } from '../helpers/factories.js';
import {
  declarePaneSeats,
  endRunUnderMaster,
  openRunUnderMaster,
  supportMaster,
} from '../helpers/support-master.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-secret-link.ts
// @direct-test-of packages/core/src/support/master-fix-route.ts
// @direct-test-of packages/core/src/support/master-seat.ts
// @direct-test-of packages/core/src/permissions/caller-seat.ts
// @direct-test-of packages/core/src/support/secret-link.ts
// @direct-test-of packages/core/src/support/secret-receipts.ts
// @direct-test-of packages/core/src/support/master-voice-notes.ts
// @direct-test-of packages/core/src/project-config/owed-slots.ts

// ISS-2095 (FB-1492): a voiced room's master asks for a slot itself, and hears that it was filled.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let hubId = '';
let hubSlug = '';
let homeSlug = '';
let strayId = '';
let straySlug = '';
let thread = '';
let token = '';
let masterBox = '';
const SECRET = 'sk_test_the_master_never_reads_this_41c9';

const door = (projectId: string) => `/api/projects/${projectId}/support/master-secret-links`;
const ask = (body: Record<string, unknown>, projectId = hubId, as = token) =>
  api(as, 'POST', door(projectId), {
    rid: w.chat?.rid,
    thread,
    why: 'sign in as the testing admin to check the report',
    kind: 'testing',
    profile: 'staging',
    actor: 'admin',
    presign: true,
    ...body,
  });
const asks = () =>
  rows<{ project_id: string; asked_by_project_id: string | null }>(
    sql`SELECT a->>'projectId' AS project_id, a->>'askedByProjectId' AS asked_by_project_id
          FROM project_variables v, jsonb_array_elements(v.requested->'asks') a`,
  );

async function testingProfile(projectId: string, ref: string) {
  await rows(sql`INSERT INTO project_testing_profiles (project_id, profile_id, revision, document, updated_by)
    VALUES (${projectId}::uuid, 'staging', 1, ${JSON.stringify({
      $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
      version: 1,
      id: 'staging',
      actors: {
        admin: {
          role: 'project-admin',
          credential: ref,
          signIn: { loginRoute: '/api/auth/local', email: 'admin@hub.test' },
        },
      },
      services: {},
      limits: [],
    })}::jsonb, ${w.ownerId}::uuid)`);
}

beforeAll(async () => {
  await w.start();
  const chat = w.chat as NonNullable<typeof w.chat>;
  const [home] = await rows<{ slug: string; org_id: string }>(
    sql`SELECT slug, org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  homeSlug = String(home?.slug);
  const orgId = String(home?.org_id);
  const hub = await createTestProject(w.ownerId, { orgId, name: 'Hub product' });
  const stray = await createTestProject(w.ownerId, { orgId, name: 'Stray product' });
  hubId = hub.id;
  strayId = stray.id;
  const slugs = await rows<{ id: string; slug: string }>(
    sql`SELECT id::text, slug FROM projects WHERE id IN (${hubId}::uuid, ${strayId}::uuid)`,
  );
  hubSlug = String(slugs.find((p) => p.id === hubId)?.slug);
  straySlug = String(slugs.find((p) => p.id === strayId)?.slug);
  await w.bindTarget({
    rids: [chat.rid],
    masterVoice: { projects: [homeSlug, hubSlug], readers: 'users' },
  });
  await testingProfile(hubId, 'secret://testing/hub-admin');
  await testingProfile(w.projectId, 'secret://testing/home-admin');
  ({ token, deviceId: masterBox } = await supportMaster(hubId));
});

afterAll(async () => {
  await w.stop();
});

describe('a master asks for a credential in a room it voices', () => {
  it('takes a member’s thread of the voiced room', async () => {
    const chat = w.chat as NonNullable<typeof w.chat>;
    thread = await chat.say(chat.alice, 'please check the hub report');
    await expect
      .poll(
        async () =>
          (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${thread}`)).length,
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0);
  });

  it('refuses by name, making nothing', async () => {
    const otherProject = await ask({ project: straySlug });
    expect(refusalCodes(otherProject.body)).toContain('SUPPORT_SECRET_PROJECT_NOT_ALLOWED');
    const notWritable = await ask({ project: homeSlug });
    expect(refusalCodes(notWritable.body)).toContain('SUPPORT_SECRET_PROJECT_NOT_ALLOWED');
    const noRoom = await ask({ rid: 'NOT-A-ROOM' });
    expect(refusalCodes(noRoom.body)).toContain('SUPPORT_ROOM_UNKNOWN');
    const noThread = await ask({ thread: 'nothreadatall1234' });
    expect(refusalCodes(noThread.body)).toContain('SUPPORT_THREAD_UNKNOWN');
    const person = await ask({}, hubId, w.owner);
    expect(refusalCodes(person.body)).toContain('SUPPORT_SECRET_NOT_A_MASTER');
    expect(await asks()).toEqual([]);
  });

  // ISS-2095 r2: a run or job shares the master's checkout credential; neither is the master's seat
  it('refuses a run’s, a job’s and an unplaced agent’s token at the master doors, by name', async () => {
    const notes = (as: string, headers: Record<string, string> = {}) =>
      api(
        as,
        'POST',
        `/api/projects/${hubId}/support/master-notes`,
        { rid: w.chat?.rid, text: 'a note' },
        headers,
      );
    const secretAs = (as: string, headers: Record<string, string> = {}) =>
      api(
        as,
        'POST',
        door(hubId),
        {
          rid: w.chat?.rid,
          thread,
          why: 'w',
          kind: 'testing',
          profile: 'staging',
          actor: 'admin',
          presign: true,
        },
        headers,
      );
    // a run the box declared: one naming no run is refused before any door (ISS-2410)
    const runId = await openRunUnderMaster(hubId, masterBox);
    const run = { 'x-forge-run': runId };
    const job = { 'x-forge-job': '53077902-cb16-408f-904c-e0e4b762a1c9' };
    const { resolveProjectHandle } = await import('../../src/conversations/index.js');
    const { db } = await import('../../src/db/client.js');
    const handle = await db.transaction((tx) => resolveProjectHandle(tx, hubId));
    const unplaced = await patToken(handle.userId, [hubId]);
    for (const [who, res] of [
      ['run at the secret link', await secretAs(token, run)],
      ['job at the secret link', await secretAs(token, job)],
      ['unplaced at the secret link', await secretAs(unplaced)],
      ['run at master notes', await notes(token, run)],
      ['unplaced at master notes', await notes(unplaced)],
    ] as const) {
      expect([who, res.status, refusalCodes(res.body)]).toEqual([
        who,
        403,
        ['SUPPORT_MASTER_SEAT_REQUIRED'],
      ]);
      expect(JSON.stringify(res.body)).toContain('Return the act to the master');
    }
    await endRunUnderMaster(runId);
    expect(await asks()).toEqual([]);
  });

  // rule decision-authority: the owner-mode channel agent is the master voicing the room (ISS-2027)
  it('keeps the master doors for the master voicing an owner-mode room, and a person’s session reads as them', async () => {
    const chat = w.chat as NonNullable<typeof w.chat>;
    const owned = await w.retarget({
      masterVoice: {
        projects: [homeSlug, hubSlug],
        readers: 'users',
        grants: { abilities: ['owner_mode'], owner: chat.alice.userId },
      },
    });
    expect(owned.status, JSON.stringify(owned.body)).toBe(200);
    const home = (await supportMaster(w.projectId)).token;
    const notes = (as: string, text: string) =>
      api(as, 'POST', `/api/projects/${w.projectId}/support/master-notes`, { rid: chat.rid, text });
    const byMaster = await notes(home, 'the owner decides releases here');
    expect(byMaster.status, JSON.stringify(byMaster.body)).toBe(201);
    const context = await api(
      token,
      'GET',
      `/api/projects/${hubId}/support/context?rid=${chat.rid}`,
    );
    expect(context.status, JSON.stringify(context.body)).toBe(200);

    const session = (
      await mintPat({
        permissions: ['*'],
        userId: w.ownerId,
        name: `turn:${randomUUID()}`,
        deviceId: await createTestDevice(w.ownerId),
        projectIds: [w.projectId],
        grantEpoch: PAT_GRANT_EPOCH,
      })
    ).plaintext;
    const read = await api(
      session,
      'GET',
      `/api/projects/${w.projectId}/support/context?rid=${chat.rid}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
  });

  it('fills the asking project’s slot once and tells that master, never the value', async () => {
    const made = await ask({});
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const body = made.body as { project: string; link: string; write: { url: string } };
    expect(body.project).toBe(hubSlug);
    expect(body.link).toContain(`/projects/${hubSlug}/settings?tab=variables&ask=`);
    expect(await asks()).toEqual([{ project_id: hubId, asked_by_project_id: hubId }]);

    const path = new URL(body.write.url).pathname;
    const put = () =>
      app.fetch(new Request(`http://forge.test${path}`, { method: 'PUT', body: SECRET }));
    expect((await put()).status).toBe(200);
    expect((await put()).status).not.toBe(200);
    const held = await rows<{ project_id: string; scope: string; name: string }>(
      sql`SELECT project_id::text, scope, name FROM project_secrets`,
    );
    expect(held).toEqual([{ project_id: hubId, scope: 'testing', name: 'hub-admin' }]);

    await expect
      .poll(
        async () =>
          (
            await rows<{ note: string; projects: string[] }>(
              sql`SELECT input->>'note' AS note, output->'voiced'->'projects' AS projects
                FROM support_actions WHERE external_id LIKE 'secret-filled:%'`,
            )
          ).map((r) => [r.note.includes('testing profile staging'), r.projects]),
        { timeout: 20_000 },
      )
      .toEqual([[true, [hubId]]]);
    const all = await rows(sql`SELECT input::text, output::text FROM support_actions`);
    expect(JSON.stringify(all)).not.toContain(SECRET);
    expect(JSON.stringify(made.body)).not.toContain(SECRET);
  });
});

describe('a master pane with runs open under it', () => {
  // ISS-2095 r3: a run's subagent calling from outside its own checkout names no run; while runs are
  // open under the master, only a call naming the pane's lead seat is the master's
  it('gives the master seat to the pane’s lead alone while a run is open under it', async () => {
    const notes = (headers: Record<string, string>) =>
      api(
        token,
        'POST',
        `/api/projects/${hubId}/support/master-notes`,
        { rid: w.chat?.rid, text: 'a note' },
        headers,
      );
    const context = (headers: Record<string, string>) =>
      api(
        token,
        'GET',
        `/api/projects/${hubId}/support/context?rid=${w.chat?.rid}`,
        undefined,
        headers,
      );
    const run = await openRunUnderMaster(hubId, masterBox);
    try {
      const before = await context({});
      expect(['runner predating pane seats', before.status]).toEqual([
        'runner predating pane seats',
        200,
      ]);

      await declarePaneSeats(masterBox);
      for (const [who, headers] of [
        ['a call naming no seat', {}],
        ['a subagent of the pane', { 'x-forge-seat': 'subagent' }],
        ['a seat no pane names', { 'x-forge-seat': 'master' }],
        ['the lead naming a run', { 'x-forge-seat': 'lead', 'x-forge-run': run }],
      ] as const) {
        const res = await notes(headers);
        expect([who, res.status, refusalCodes(res.body)]).toEqual([
          who,
          403,
          ['SUPPORT_MASTER_SEAT_REQUIRED'],
        ]);
      }
      const unseated = JSON.stringify((await notes({})).body);
      expect(unseated).toContain(`1 run(s) are open under the master (${run})`);
      expect(unseated).toContain('forge-runner api');

      const lead = await context({ 'x-forge-seat': 'lead' });
      expect(['the pane’s lead', lead.status]).toEqual(['the pane’s lead', 200]);
    } finally {
      await endRunUnderMaster(run);
    }
    const after = await context({});
    expect(['no run open', after.status]).toEqual(['no run open', 200]);
  });
});

describe('a testing actor declared before its value', () => {
  it('declares it owed, and the master’s link asks for its first value', async () => {
    const profile = (document: Record<string, unknown>) =>
      api(w.owner, 'PUT', `/api/projects/${hubId}/testing-profiles/stg`, {
        baseRevision: null,
        document: {
          $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
          version: 1,
          id: 'stg',
          services: {},
          limits: [],
          ...document,
        },
      });
    // with its sign-in, so the password the link asks for can sign in (ISS-2413 c11)
    const signIn = { loginRoute: '/api/auth/local', email: 'sim-employee@hub.test' };
    const declared = await profile({
      actors: {
        simEmployee: { role: 'project-member', credential: 'secret://test/sim-employee', signIn },
      },
    });
    expect(declared.status, JSON.stringify(declared.body)).toBe(200);
    const warned = (declared.body as { warnings?: { code: string }[] }).warnings ?? [];
    expect(warned.map((x) => x.code)).toEqual(['TESTING_SECRET_OWED']);
    const read = await api(w.owner, 'GET', `/api/projects/${hubId}/testing-profiles/stg`);
    const standing = (read.body as { signIn: { actors: Record<string, { owed: boolean }> } }).signIn
      .actors.simEmployee;
    expect(standing?.owed).toBe(true);

    const made = await ask({ profile: 'stg', actor: 'simEmployee', presign: false });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const body = made.body as { held: boolean; says: string };
    expect(body.held).toBe(false);
    expect(body.says).toContain('Give this link as the place to enter the value');

    const held = await api(w.owner, 'POST', `/api/projects/${hubId}/capabilities/check`, {
      want: 'a test account to sign in',
    });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    const accounts = (held.body as { check: { held: { name: string }[] } }).check.held.map(
      (h) => h.name,
    );
    expect(accounts).toContain('staging/admin');
    expect(accounts).not.toContain('stg/simEmployee');
    const stored = await api(
      w.owner,
      'GET',
      `/api/projects/${hubId}/variables/stored-where?q=${encodeURIComponent('sim employee')}`,
    );
    expect(stored.status, JSON.stringify(stored.body)).toBe(200);
    const found = (stored.body as { found: { name: string }[] }).found.map((f) => f.name);
    expect(found).not.toContain('stg/simEmployee');
  });
});
