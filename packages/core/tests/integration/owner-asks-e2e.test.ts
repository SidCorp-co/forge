/**
 * REQ-130 BC-4, BC-5: an owner's ask an agent takes becomes a record with who carries it and a due
 * time; one past its due with no word since reads slipped; the owner's evening message lists the day's
 * asks, or is one line where nothing slipped, and is told once a day.
 *
 * @direct-test-of packages/core/src/support/owner-ask-store.ts
 * @direct-test-of packages/core/src/support/owner-ask-routes.ts
 * @direct-test-of packages/core/src/support/owner-ask-summary.ts
 * @direct-test-of packages/core/src/owner-summary-sweep.ts
 * @direct-test-of packages/core/src/support/promise-flag.ts
 * @direct-test-of packages/core/src/support/late-promise.ts
 * @direct-test-of packages/core/src/support/owner-notice.ts
 * @direct-test-of packages/core/src/support/master-voice-post.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let token = '';
const LOCAL = 7 * 3_600_000;
const inHours = (h: number) => {
  const midnight = (Math.floor((Date.now() + LOCAL) / 86_400_000) + 1) * 86_400_000 - LOCAL;
  return new Date(Math.min(Date.now() + h * 3_600_000, midnight - 1_000)).toISOString();
};
const base = () => `/api/projects/${projectId}/support/owner-asks`;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const filed = {
  askedBy: 'roto',
  source: 'DM',
  what: 'Find why ISS-300 sat at needs_info after the ruling',
  carriedBy: 'forge master',
};

describe('the owner-ask record', () => {
  let id = '';

  it('is written with its carrier and due, and a due not in the future is refused by name', async () => {
    const past = await api(token, 'POST', base(), { ...filed, dueAt: inHours(-1) });
    expect(past.status, JSON.stringify(past.body)).toBe(400);
    expect(JSON.stringify(past.body)).toContain('SUPPORT_OWNER_ASK_DUE_PAST');

    const bare = await api(token, 'POST', base(), { askedBy: 'roto', what: 'a thing to do' });
    expect(bare.status).toBeGreaterThanOrEqual(400);

    const ok = await api(token, 'POST', base(), { ...filed, dueAt: inHours(10) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    id = ok.body.id as string;
    expect(ok.body).toMatchObject({ status: 'open', carriedBy: 'forge master', slipped: false });
  });

  it('reads slipped once past its due with no word since, and a word clears it', async () => {
    await db.execute(sql`UPDATE support_owner_asks
      SET due_at = now() - interval '2 hours', last_update_at = now() - interval '5 hours'
      WHERE id = ${id}`);
    const listed = await api(token, 'GET', base());
    expect((listed.body.asks as Doc[])[0]).toMatchObject({ id, slipped: true });

    const late = await api(token, 'PATCH', `${base()}/${id}`, { dueAt: inHours(-1) });
    expect(late.status).toBe(400);
    const said = await api(token, 'PATCH', `${base()}/${id}`, {
      note: 'cause found',
      dueAt: inHours(6),
      waitsOn: 'the owner',
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
    expect(said.body).toMatchObject({ slipped: false, waitsOn: 'the owner', note: 'cause found' });
  });

  it('tells the owner one evening message, listing the slipped day or one line, once a day', async () => {
    const { ownerAskSummaryOf } = await import('../../src/support/index.js');
    const { tellOwnerSummaries } = await import('../../src/owner-summary-sweep.js');
    const calm = await ownerAskSummaryOf(projectId, new Date());
    expect(calm).toMatchObject({ slipped: 0, body: null, asks: 1 });

    await db.execute(sql`UPDATE support_owner_asks
      SET due_at = now() - interval '1 hour', last_update_at = now() - interval '3 hours'
      WHERE id = ${id}`);
    const slipped = await ownerAskSummaryOf(projectId, new Date());
    expect(slipped?.slipped).toBe(1);
    expect(slipped?.body).toContain('past its due with no word since');
    expect(slipped?.body).toContain('waits on the owner');

    expect(await tellOwnerSummaries()).toBe(1);
    await tellOwnerSummaries();
    const told = (await db.execute(sql`
      SELECT count(*)::int AS n FROM notifications
       WHERE project_id = ${projectId} AND dedupe_key LIKE 'owner-asks-summary:%'`)) as unknown as {
      n: number;
    }[];
    expect(told[0]?.n).toBe(1);
  });

  it('refuses a word on a settled ask by name', async () => {
    const done = await api(token, 'PATCH', `${base()}/${id}`, { status: 'done', note: 'told him' });
    expect(done.status).toBe(200);
    const again = await api(token, 'PATCH', `${base()}/${id}`, { note: 'more' });
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain('SUPPORT_OWNER_ASK_SETTLED');
    const unknown = await api(
      token,
      'PATCH',
      `${base().replace(projectId, projectId)}/00000000-0000-4000-8000-000000000000`,
      { note: 'x' },
    );
    expect(JSON.stringify(unknown.body)).toContain('SUPPORT_OWNER_ASK_UNKNOWN');
  });
});

describe('a promise is derived from the queue (REQ-130 BC-7, ISS-2042)', () => {
  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
  const bell = async (like: string) =>
    (
      (await db.execute(sql`
      SELECT count(*)::int AS n FROM notifications
       WHERE project_id = ${projectId} AND dedupe_key LIKE ${like}`)) as unknown as { n: number }[]
    )[0]?.n;

  it('flags a later day that names nothing that blocks or waits, to the owner, and hands the flag back', async () => {
    const late = await api(token, 'POST', base(), {
      ...filed,
      what: 'em lam 22/12 cho ban',
      dueAt: inDays(3),
    });
    expect(late.status, JSON.stringify(late.body)).toBe(201);
    expect(late.body.flag).toMatchObject({ teaching: expect.stringContaining('promised') });
    expect(await bell('late-promise:%')).toBe(1);
  });

  it("reads the later day in the ask's own words when its due says today (ISS-2042 c2)", async () => {
    const day = new Date(Date.now() + LOCAL + 86_400_000);
    const said = `em làm ${day.getUTCDate()}/${day.getUTCMonth() + 1}/${day.getUTCFullYear()}`;
    const late = await api(token, 'POST', base(), { ...filed, what: said, dueAt: inHours(2) });
    expect(late.body.flag, JSON.stringify(late.body)).toMatchObject({
      day: day.toISOString().slice(0, 10),
    });
    expect(await bell('late-promise:%')).toBe(2);
  });

  it("flags an agent's comment moving unblocked work to tomorrow, never a person's or a blocked issue's", async () => {
    const { flagCommentPromise } = await import('../../src/support/late-promise.js');
    const issue = await createTestIssue(projectId, ownerId, 71, {
      status: 'open',
      createdAt: new Date(),
    });
    const parked = await createTestIssue(projectId, ownerId, 72, {
      status: 'on_hold',
      createdAt: new Date(),
    });
    const comment = (issueId: string, authored: 'human' | 'agent', body: string) =>
      flagCommentPromise({ projectId, issueId, commentId: randomUUID(), authored, body });
    await comment(issue.id, 'human', 'Em làm ngày mai.');
    await comment(parked.id, 'agent', 'Em làm ngày mai.');
    await comment(issue.id, 'agent', 'Em làm ngày mai, sau khi release lên.');
    expect(await bell('late-promise:comment:%')).toBe(0);
    await comment(issue.id, 'agent', 'Em làm ngày mai.');
    expect(await bell('late-promise:comment:%')).toBe(1);
  });

  it("flags an agent's comment naming a relative day, a weekday or a month, in both languages (REQ-130 BC-7)", async () => {
    const issue = await createTestIssue(projectId, ownerId, 73, {
      status: 'open',
      createdAt: new Date(),
    });
    const { flagCommentPromise } = await import('../../src/support/late-promise.js');
    const later = new Date(Date.now() + 3 * 86_400_000);
    const month = later.toLocaleString('en', { month: 'short', timeZone: 'Asia/Ho_Chi_Minh' });
    const dayOfMonth = later.toLocaleString('en', { day: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
    const planted = [
      'Mai em làm.',
      'Tuần sau em làm việc này.',
      "I'll start this on Monday.",
      `Will do on ${dayOfMonth} ${month}.`,
    ];
    const silent: string[] = [];
    for (const body of planted) {
      const commentId = randomUUID();
      await flagCommentPromise({
        projectId,
        issueId: issue.id,
        commentId,
        authored: 'agent',
        body,
      });
      if ((await bell(`late-promise:comment:${commentId}`)) !== 1) silent.push(body);
    }
    expect(silent, 'BC-7: later days promised with nothing named rang no bell').toEqual([]);
  });

  it('reads a comment from the day it was written, not the day its delivery ran', async () => {
    const { flagCommentPromise } = await import('../../src/support/late-promise.js');
    const issue = await createTestIssue(projectId, ownerId, 74, {
      status: 'open',
      createdAt: new Date(),
    });
    const [comment] = (await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body, created_at)
      VALUES (${issue.id}, ${ownerId}, 'Mai em lam.', '2026-01-05T03:00:00Z')
      RETURNING id::text AS id`)) as unknown as { id: string }[];
    await flagCommentPromise({
      projectId,
      issueId: issue.id,
      commentId: String(comment?.id),
      authored: 'agent',
      body: 'Mai em lam.',
    });
    const [rung] = (await db.execute(sql`
      SELECT title FROM notifications
       WHERE dedupe_key = ${`late-promise:comment:${comment?.id}`}`)) as unknown as {
      title: string;
    }[];
    expect(rung?.title).toContain('2026-01-06');
  });

  it('does not flag a promise that names what waits, nor one for today', async () => {
    const rungBefore = await bell('late-promise:%');
    const waits = await api(token, 'POST', base(), {
      ...filed,
      what: 'waits on the release',
      dueAt: inDays(3),
      waitsOn: 'the v0.5 release',
    });
    expect(waits.body.flag).toBeUndefined();
    const today = await api(token, 'POST', base(), {
      ...filed,
      what: 'today is today',
      dueAt: inHours(2),
    });
    expect(today.body.flag).toBeUndefined();
    expect(await bell('late-promise:%')).toBe(rungBefore);
  });

  it('lists a reply that took an ask with no record beside it in the evening message, and not one with a record', async () => {
    const { ownerAskSummaryOf } = await import('../../src/support/index.js');
    const rows = async <T>(q: ReturnType<typeof sql>) => [
      ...((await db.execute(q)) as unknown as T[]),
    ];
    const connectionId = randomUUID();
    await rows(sql`INSERT INTO integration_connections (id, owner_type, owner_id, provider, config)
      VALUES (${connectionId}, 'user', ${ownerId}, 'rocketchat', '{}'::jsonb)`);
    const [binding] = await rows<{ id: string }>(sql`
      INSERT INTO integration_bindings (project_id, connection_id, provider, role, config, label)
      VALUES (${projectId}, ${connectionId}, 'rocketchat', 'service', '{"rids":["GROUP9"]}'::jsonb, 'support')
      RETURNING id`);
    const [room] = await rows<{ id: string }>(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
      VALUES (${projectId}, ${String(binding?.id)}, ${connectionId}, 'GROUP9', ${ownerId})
      RETURNING id`);
    const before = await ownerAskSummaryOf(projectId, new Date());
    const asksBefore = before?.asks ?? 0;
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, created_at)
      VALUES (${String(room?.id)}, ${projectId}, 't-took', 'reply', 'session',
              ${JSON.stringify({ text: 'yes', tookAsk: true })}::jsonb, now() - interval '3 hours')`);
    const { retryLatePromises } = await import('../../src/support/index.js');
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
      VALUES (${String(room?.id)}, ${projectId}, 't-late', 'reply', 'session',
              ${JSON.stringify({ text: 'Em làm ngày mai nhé.' })}::jsonb, 'msg-late'),
             (${String(room?.id)}, ${projectId}, 't-waits', 'reply', 'session',
              ${JSON.stringify({ text: 'Em làm ngày mai, đang chờ anh duyệt.' })}::jsonb, 'msg-waits')`);
    await retryLatePromises();
    await retryLatePromises();
    expect(await bell('late-promise:post:%')).toBe(1);
    const unrecorded = await ownerAskSummaryOf(projectId, new Date());
    expect(unrecorded?.asks).toBe(asksBefore + 1);
    expect(unrecorded?.body).toContain('has no record');
    // a record within ten minutes of the reply is that ask's record
    await rows(sql`INSERT INTO support_owner_asks (project_id, asked_by, what, carried_by, due_at, created_at)
      VALUES (${projectId}, 'roto', 'the thing', 'agent', now() + interval '5 hours', now() - interval '3 hours' + interval '2 minutes')`);
    const recorded = await ownerAskSummaryOf(projectId, new Date());
    expect(recorded?.body ?? '').not.toContain('has no record');
  });
});

describe('an ask a master takes in a room it voices (REQ-130 BC-4, ISS-1855 c4)', () => {
  it("lists a master's take with no record and its promise past due, charged to the master's project, never the room's", async () => {
    const { ownerAskSummaryOf, projectsWithOwnerAsks } = await import('../../src/support/index.js');
    const { supportMasterPostRequestSchema } = await import('@forge/contracts/support-channel');
    expect(
      supportMasterPostRequestSchema.safeParse({ text: 'I will do it', tookAsk: true }).success,
    ).toBe(true);
    const rows = async <T>(q: ReturnType<typeof sql>) => [
      ...((await db.execute(q)) as unknown as T[]),
    ];
    const home = (await createTestProject(ownerId)).id;
    const master = (await createTestProject(ownerId)).id;
    const connectionId = randomUUID();
    await rows(sql`INSERT INTO integration_connections (id, owner_type, owner_id, provider, config)
      VALUES (${connectionId}, 'user', ${ownerId}, 'rocketchat', '{}'::jsonb)`);
    const [binding] = await rows<{ id: string }>(sql`
      INSERT INTO integration_bindings (project_id, connection_id, provider, role, config, label)
      VALUES (${home}, ${connectionId}, 'rocketchat', 'service', '{"rids":["OPS1"]}'::jsonb, 'ops')
      RETURNING id`);
    const [room] = await rows<{ id: string }>(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
      VALUES (${home}, ${String(binding?.id)}, ${connectionId}, 'OPS1', ${(await createTestUser({ verified: true })).id})
      RETURNING id`);
    expect(await ownerAskSummaryOf(master, new Date())).toBeNull();
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
      VALUES (${String(room?.id)}, ${home}, 't-master', 'routed', 'session', 'master_post',
              ${JSON.stringify({ text: 'I will fix it', voice: 'master', tookAsk: true, for: master })}::jsonb,
              'msg-took', now() - interval '3 hours')`);
    const took = await ownerAskSummaryOf(master, new Date());
    expect(took?.body).toContain('has no record');
    expect(await ownerAskSummaryOf(home, new Date())).toBeNull();
    expect(await projectsWithOwnerAsks(new Date())).toContain(master);
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input)
      VALUES (${String(room?.id)}, ${home}, 't-master', 'routed', 'session', 'master_promise',
              ${JSON.stringify({ what: 'send the fixed report', voice: 'master', for: master, dueAt: new Date(Date.now() - 4 * 3_600_000).toISOString() })}::jsonb)`);
    const late = await ownerAskSummaryOf(master, new Date());
    expect(late?.body).toContain('send the fixed report');
    expect(late?.body).toContain('past its due by 4 h');
    expect(late?.slipped).toBe(2);
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input)
      VALUES (${String(room?.id)}, ${home}, 't-master', 'routed', 'session', 'master_promise',
              ${JSON.stringify({ what: 'tell them when ISS-7 is live', voice: 'master', for: master, waitsOn: 'issue ISS-7 live', dueAt: new Date(Date.now() + 48 * 3_600_000).toISOString() })}::jsonb)`);
    const waiting = await ownerAskSummaryOf(master, new Date());
    expect(waiting?.body, 'waiting on an issue, before its time: not slipped').not.toContain(
      'ISS-7',
    );
    expect(waiting?.slipped).toBe(2);
  });
});

describe('a quiet day still ends in one line (REQ-130 BC-5)', () => {
  it('tells a project whose issues moved but that held no ask one line, once', async () => {
    const { tellOwnerSummaries } = await import('../../src/owner-summary-sweep.js');
    const quietOwner = (await createTestUser({ verified: true })).id;
    const quiet = (await createTestProject(quietOwner)).id;
    const issue = await createTestIssue(quiet, quietOwner, 1, {
      status: 'open',
      createdAt: new Date(),
    });
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source)
      VALUES ('issue', ${issue.id}, 'open', 'in_progress', 'user', 'agent', 'test')`);
    await tellOwnerSummaries();
    await tellOwnerSummaries();
    const told = (await db.execute(sql`
      SELECT title, count(*) OVER ()::int AS n FROM notifications
       WHERE project_id = ${quiet} AND dedupe_key LIKE 'owner-asks-summary:%'`)) as unknown as {
      title: string;
      n: number;
    }[];
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: 'Today: no asks, nothing slipped', n: 1 });
  });
});
