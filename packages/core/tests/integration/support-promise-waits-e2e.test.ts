import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

const H = vi.hoisted(() => ({ mr: 'open' as 'open' | 'merged', reachable: true }));
vi.mock('../../src/integrations/source-host/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/index.js')>()),
  resolveSourceHost: async () => {
    if (!H.reachable) throw new Error('no source host is bound to this project');
    return {
      fullName: 'sidcorp/catalog-fe',
      words: { sigil: '!' },
      readChangeRequest: async () => ({
        state: H.mr,
        mergedAt: H.mr === 'merged' ? new Date().toISOString() : null,
      }),
      branchHead: async () => '63634c3f00000000000000000000000000000000',
    };
  },
}));

import { db } from '../../src/db/client.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestRelease,
  rows,
  seedIssueStatus,
} from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-promise.ts
// @direct-test-of packages/core/src/support/master-promise-read.ts
// @direct-test-of packages/core/src/support/master-ledger-routes.ts
// @direct-test-of packages/core/src/execution-ports-cases.ts
// @direct-test-of packages/core/src/masters/held-events-read.ts
// ISS-2283 c116, c117 (FB-1682): a room promise waits on what Forge reads, and a master reads every open promise.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let project = '';
let other = '';
let room = '';
const HOUR = 3_600_000;
const THREAD = 'CATthread00000001';

async function promise(o: {
  what: string;
  dueInH: number;
  projectId?: string;
  released?: boolean;
}) {
  const [p] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, created_at)
    VALUES (${room}::uuid, ${project}::uuid, ${THREAD}, 'routed', 'session', 'master_promise',
            ${JSON.stringify({ what: o.what, by: w.ownerId, voice: 'master', for: o.projectId ?? project, dueAt: new Date(Date.now() + o.dueInH * HOUR).toISOString() })}::jsonb,
            ${o.released ? JSON.stringify({ released: { by: w.ownerId, reason: 'withdrawn' } }) : null}::jsonb,
            now())
    RETURNING id`);
  return String(p?.id);
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  project = w.projectId;
  const [org] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${project}::uuid`,
  );
  other = (await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Catalog BE' }))
    .id;
  await addProjectMember(other, w.ownerId, 'owner');
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate Forge for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: project,
        role: 'service',
        target: { provider: 'rocketchat', rids: [chat.rid3], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  [{ id: room } = { id: '' }] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid3} AND project_id = ${project}::uuid`,
  );
  expect(room).not.toBe('');
}, 240_000);

afterAll(() => w.stop());

const door = (id: string) => `/api/projects/${project}/support/master-promises/${id}`;
const promisesOwed = async () =>
  ((await casesOwedPorts.roomAsksOwed?.(project)) ?? []).filter((a) => a.promise);
const dueIds = async () => (await promisesOwed()).map((p) => p.id);

describe('ISS-2283 c116: a promise made to wait on a merge request is not due until it merges', () => {
  it('a promise 26 h late waiting on an open request is owed to nobody; merging it makes it due once, saying so', async () => {
    const id = await promise({ what: 'tell the room when !351 is on production', dueInH: -26 });
    expect(await dueIds(), 'late and waiting on nothing: due').toContain(id);

    const moved = await api(w.owner, 'POST', door(id), {
      waitsOn: 'merge request 351 merged',
      reason: 'only the owner merges !351',
    });
    // red before: the door's body took only `to` and `reason`, so `waitsOn` was refused as an unknown key
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.waitsOn).toBe('merge request 351 merged');
    H.mr = 'open';
    expect(await dueIds(), 'the request is open: no master is placed for it').not.toContain(id);

    H.mr = 'merged';
    const due = (await promisesOwed()).find((p) => p.id === id);
    expect(due?.question).toContain('what it waited on happened: merge request !351 (merged');
  });

  it('FB-1610: a due promise waiting on a merge is put on the next day, leaves the due line, and comes back then', async () => {
    const id = await promise({ what: 'tell bob when !352 is on production', dueInH: -3 });
    expect(await dueIds()).toContain(id);
    for (const until of [
      new Date(Date.now() - HOUR).toISOString(),
      new Date(Date.now() + 31 * 24 * HOUR).toISOString(),
    ]) {
      const refused = await api(w.owner, 'POST', door(id), { until, reason: 'later' });
      expect(refused.status, JSON.stringify(refused.body)).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('SUPPORT_PROMISE_UNTIL_INVALID');
    }
    const until = new Date(Date.now() + 24 * HOUR).toISOString();
    const moved = await api(w.owner, 'POST', door(id), {
      until,
      waitsOn: 'merge request 352 merged',
      reason: 'only the owner merges !352, tomorrow',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({
      until,
      waitsOn: 'merge request 352 merged',
      released: false,
    });
    H.mr = 'open';
    expect(await dueIds()).not.toContain(id);
    const [kept] = await rows<{ moves: { until?: string; by?: string }[] }>(
      sql`SELECT output->'moves' AS moves FROM support_actions WHERE id = ${id}::uuid AND output->'released' IS NULL`,
    );
    expect(kept?.moves.at(-1)).toMatchObject({ until, by: w.ownerId });
    await db.execute(sql`
      UPDATE support_actions SET input = jsonb_set(input, '{dueAt}', to_jsonb(${new Date(Date.now() - 60_000).toISOString()}::text))
       WHERE id = ${id}::uuid`);
    const back = (await promisesOwed()).find((p) => p.id === id);
    expect(back?.question).toContain(
      'its later time came; it still waits on merge request 352 merged',
    );
  });

  it('a request Forge cannot read is said on the promise, which comes due by its time alone', async () => {
    const id = await promise({ what: 'send the build notes', dueInH: -2 });
    await api(w.owner, 'POST', door(id), {
      waitsOn: 'merge request 77 merged',
      reason: 'waits on the vendor merge',
    });
    H.reachable = false;
    try {
      const due = (await promisesOwed()).find((p) => p.id === id);
      expect(due?.question).toContain('no source host is bound to this project');
      expect(due?.question).toContain('no wake comes by itself');
    } finally {
      H.reachable = true;
    }
  });

  it('refuses a wait Forge reads nothing in, by name with the forms, and changes nothing', async () => {
    const id = await promise({ what: 'confirm the mailbox', dueInH: -1 });
    const refused = await api(w.owner, 'POST', door(id), {
      waitsOn: 'until the owner merges it',
      reason: 'owner',
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('SUPPORT_PROMISE_WAIT_UNREAD');
    expect(JSON.stringify(refused.body)).toContain('merge request <number> merged');
    const [row] = await rows<{ waits: string | null }>(
      sql`SELECT input->>'waitsOn' AS waits FROM support_actions WHERE id = ${id}::uuid`,
    );
    expect(row?.waits).toBeNull();
  });
});

describe('ISS-2283 c117: a master reads every open promise of its project', () => {
  it('lists one late, one due tomorrow and one waiting on a request with its moves; not one released, not another project’s', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE tool = 'master_promise'`);
    const late = await promise({ what: 'late one', dueInH: -3 });
    const tomorrow = await promise({ what: 'tomorrow one', dueInH: 24 });
    const waiting = await promise({ what: 'waiting one', dueInH: -30 });
    await api(w.owner, 'POST', door(waiting), {
      waitsOn: 'merge request 351 merged',
      reason: 'only the owner merges !351',
    });
    const bare = await promise({ what: 'tell them when ISS-9330 is live', dueInH: 48 });
    await createTestRelease(project, '0.52.0', [], new Date());
    const shipped = await promise({ what: 'tell them 0.52.0 is out', dueInH: 50 });
    const coming = await promise({ what: 'tell them when v0.60.0 ships.', dueInH: 52 });
    const address = await promise({ what: 'tell them 10.0.0.12 answers again', dueInH: 54 });
    const released = await promise({ what: 'released one', dueInH: -5, released: true });
    const theirs = await promise({ what: 'another project’s', dueInH: -5, projectId: other });

    const read = await api(w.owner, 'GET', `/api/projects/${project}/support/master-promises`);
    // red before: no such read; only a promise past its time was ever shown, in the brief alone
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const listed = read.body.promises as Array<Record<string, unknown>>;
    const ids = listed.map((p) => p.id);
    expect(ids).toEqual([waiting, late, tomorrow, bare, shipped, coming, address]);
    // ISS-2288 c135: one that names an issue and waits on nothing is marked so, with the words that make it wait
    const b = listed.find((p) => p.id === bare);
    expect(b?.waitsOnNothing, 'red: no mark on a promise waiting on nothing').toContain(
      'names ISS-9330 but waits on nothing',
    );
    expect(b?.waitsOnNothing).toContain('"waitsOn":"issue ISS-9330 live"');
    expect(listed.find((p) => p.id === late)?.waitsOnNothing).toBeUndefined();
    // the same for one naming a release, shipped or still to come; an address is no release
    for (const [id, version] of [
      [shipped, '0.52.0'],
      [coming, '0.60.0'],
    ] as const) {
      const said = String(listed.find((p) => p.id === id)?.waitsOnNothing);
      expect(said, `red: no mark on release ${version}`).toContain(
        `names release ${version} but waits on nothing`,
      );
      expect(said).toContain(`"waitsOn":"release ${version}"`);
    }
    expect(listed.find((p) => p.id === address)?.waitsOnNothing).toBeUndefined();
    expect(ids).not.toContain(released);
    expect(ids).not.toContain(theirs);
    const w8 = listed.find((p) => p.id === waiting);
    expect(w8).toMatchObject({
      rid: chat.rid3,
      thread: THREAD,
      waitsOn: 'merge request 351 merged',
    });
    expect(w8?.moves).toEqual([
      expect.objectContaining({
        by: w.ownerId,
        reason: 'only the owner merges !351',
        waitsOn: 'merge request 351 merged',
      }),
    ]);
  });
});

describe('FB-1739: a promise waiting on an issue is owed the moment that issue closes or ships', () => {
  it('the 12-24 shape: told when ISS-n is live, due in two days; owed at once when its release records it', async () => {
    const { id: issue, key } = await createTestIssue(project, w.ownerId, 9323, {
      status: 'in_progress',
      createdAt: new Date(Date.now() - 72 * HOUR),
      mergedAt: new Date(Date.now() - HOUR),
    });
    const id = await promise({ what: `post to the room when ${key} is live`, dueInH: 48 });
    const moved = await api(w.owner, 'POST', door(id), {
      waitsOn: `issue ${key} live`,
      reason: 'the person waits on the release',
    });
    // red before: Forge read no issue in a wait, so these words were refused SUPPORT_PROMISE_WAIT_UNREAD
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await dueIds(), 'still being built: owed to nobody').not.toContain(id);

    await seedIssueStatus(issue, 'closed');
    expect(await dueIds(), 'closed, but no release records it yet').not.toContain(id);
    await createTestRelease(project, '0.54.0', [issue], new Date());
    const due = (await promisesOwed()).find((p) => p.id === id);
    expect(due?.question).toContain(
      `what it waited on happened: issue ${key} live (released in 0.54.0)`,
    );
  });

  it('`issue <key> closed` is owed at the close, and a key the project does not hold is refused by name', async () => {
    const { id: issue, key } = await createTestIssue(project, w.ownerId, 9324, {
      status: 'in_progress',
      createdAt: new Date(Date.now() - 72 * HOUR),
      mergedAt: new Date(Date.now() - HOUR),
    });
    const id = await promise({ what: `tell the room when ${key} closes`, dueInH: 48 });
    expect(
      (
        await api(w.owner, 'POST', door(id), {
          waitsOn: `issue ${key} closed`,
          reason: 'the person waits on the close',
        })
      ).status,
    ).toBe(200);
    expect(await dueIds()).not.toContain(id);
    await seedIssueStatus(issue, 'closed');
    expect(await dueIds()).toContain(id);

    // ISS-2288 c135: a joined part Forge cannot read is taken and named, never dropped unsaid
    const joined = await promise({ what: `tell the room when ${key} is live`, dueInH: 168 });
    const half = await api(w.owner, 'POST', door(joined), {
      waitsOn: `issue ${key} live or the customer confirms the import`,
      reason: 'the person waits on the release',
    });
    expect(half.status, JSON.stringify(half.body)).toBe(200);
    expect(half.body.warnings, 'red: the unread part was dropped unsaid').toEqual([
      expect.objectContaining({ code: 'SUPPORT_PROMISE_WAIT_PART_UNREAD', path: '/waitsOn' }),
    ]);
    expect((half.body.warnings as { detail: string }[])[0]?.detail).toContain(
      '"the customer confirms the import"',
    );

    const none = await promise({ what: 'tell the room about ISS-99999', dueInH: -1 });
    const refused = await api(w.owner, 'POST', door(none), {
      waitsOn: 'issue ISS-99999 closed or release 0.54.0',
      reason: 'the person waits on the close',
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('SUPPORT_PROMISE_WAIT_ISSUE_UNKNOWN');
    expect(JSON.stringify(refused.body)).toContain('ISS-99999 is no issue of this project');
    const [row] = await rows<{ waits: string | null }>(
      sql`SELECT input->>'waitsOn' AS waits FROM support_actions WHERE id = ${none}::uuid`,
    );
    expect(row?.waits).toBeNull();
  });
});
