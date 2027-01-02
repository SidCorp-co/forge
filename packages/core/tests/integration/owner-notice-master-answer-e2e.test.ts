// @direct-test-of packages/core/src/support/master-check.ts
// @direct-test-of packages/core/src/stale-owner-sweep.ts
// @direct-test-of packages/core/src/support/owner-notice-window.ts
// @direct-test-of packages/core/src/support/notice-standing.ts
// @direct-test-of packages/core/src/support/checks.ts
// @direct-test-of packages/core/src/support/permission-talk.ts
// @direct-test-of packages/core/src/support/master-post-edit.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { tellStaleIssues } from '../../src/stale-owner-sweep.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { supportMaster } from '../helpers/support-master.js';
import { reminderWorld } from '../helpers/wait-reminder-world.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
const rw = reminderWorld(w);
let master: Awaited<ReturnType<typeof supportMaster>>;

beforeAll(async () => {
  await rw.open();
}, 120_000);

afterAll(() => w.stop());

describe('a stale-issue notice in a room its master voices (ISS-1855 REQ-130 BC-2)', () => {
  it('is answered by the master through the door the notice names, and the owner is told', async () => {
    await db.execute(sql`UPDATE support_rooms SET session_id = NULL WHERE rid = ${rw.state.ops}`);
    await db.execute(sql`
      UPDATE integration_bindings SET config = config || ${JSON.stringify({ masterVoice: { projects: [] } })}::jsonb
       WHERE id = ${rw.state.opsBinding}::uuid`);
    await db.execute(sql`
      UPDATE integration_bindings
         SET config = jsonb_set(config, '{operations,threads}', jsonb_build_object(${rw.state.ops}::text, jsonb_build_object(${rw.state.slug}::text, 'thr-owner'::text)))
       WHERE id = ${rw.state.opsBinding}::uuid`);
    await db.execute(
      sql`UPDATE issues SET created_at = now() - interval '30 hours' WHERE id = ${rw.state.issueId}::uuid`,
    );
    // the project's master is live: a project with none has its queue owned by its person, whose digest is one line in a direct message (ISS-2139 c8)
    await db.execute(sql`
      WITH run AS (
        INSERT INTO pipeline_runs (project_id, kind, status, started_at, metadata)
        VALUES (${w.projectId}::uuid, 'system', 'running', now(), '{}'::jsonb) RETURNING id
      )
      INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status)
      SELECT ${w.projectId}::uuid, run.id, 'master', 'running' FROM run`);
    expect(await tellStaleIssues()).toBe(1);
    const [notice] = await rows<{ thread: string }>(sql`
      SELECT thread FROM support_actions WHERE input -> 'ownerNotice' ->> 'kind' = 'stale-issues'
       AND kind = 'message_in' AND thread LIKE 'check:stale-issues-%' LIMIT 1`);
    master = await supportMaster(w.projectId);
    const [issue] = await rows<{ title: string }>(
      sql`SELECT title FROM issues WHERE id = ${rw.state.issueId}::uuid`,
    );
    const finding = `${issue?.title} has sat 30 hours, held by the project master.`;
    const url = `/api/projects/${w.projectId}/support/session/check-results`;
    // ISS-1855 c2: a master that reads the lines as settled while Forge still counts them is refused, and the owner is still owed them
    const none = await api(master.token, 'POST', url, { check: notice?.thread, finding: null });
    expect(none.status, JSON.stringify(none.body)).toBe(409);
    expect(JSON.stringify(none.body)).toContain('SUPPORT_NOTICE_LINES_STANDING');
    const res = await api(master.token, 'POST', url, { check: notice?.thread, finding });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.posted).not.toBeNull();
    const told = w.stand.linesIn(rw.state.ops).filter((l) => l.text.includes(String(issue?.title)));
    expect(told).toHaveLength(1);
    const [row] = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions WHERE kind = 'check_posted' AND thread = ${notice?.thread}`);
    expect(row?.n).toBe(1);
  });

  it('closes with nothing told once the record settles every line: the issue no longer counted stale (ISS-1855 c2)', async () => {
    const [first] = await rows<{
      thread: string;
      room_id: string;
      project_id: string;
      about: string;
    }>(sql`
      SELECT thread, room_id, project_id, input -> 'ownerNotice' ->> 'projectId' AS about FROM support_actions
       WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'stale-issues' LIMIT 1`);
    const plant = async (suffix: string) => {
      const thread = `${first?.thread.slice(0, first.thread.lastIndexOf(':') + 1)}${suffix}`;
      await db.execute(sql`
        INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
        VALUES (${first?.room_id}::uuid, ${first?.project_id}::uuid, ${thread}, 'message_in', 'core',
                ${JSON.stringify({ ownerNotice: { kind: 'stale-issues', lines: ['x'], projectId: first?.about, issueIds: [rw.state.issueId] } })}::jsonb, ${thread})`);
      return thread;
    };
    const url = `/api/projects/${w.projectId}/support/session/check-results`;
    const standing = await api(master.token, 'POST', url, {
      check: await plant('aaaaaa000001'),
      finding: null,
    });
    expect(standing.status, JSON.stringify(standing.body)).toBe(409);
    expect(JSON.stringify(standing.body)).toContain('SUPPORT_NOTICE_LINES_STANDING');
    await db.execute(
      sql`UPDATE issues SET created_at = now() WHERE id = ${rw.state.issueId}::uuid`,
    );
    const settled = await api(master.token, 'POST', url, {
      check: await plant('aaaaaa000002'),
      finding: null,
    });
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body.posted).toBeNull();
    await db.execute(
      sql`UPDATE issues SET created_at = now() - interval '30 hours' WHERE id = ${rw.state.issueId}::uuid`,
    );
  });

  it('posts one digest a day: a second prompt to a re-placed master posts nothing, one the next day does (ISS-2072 c4)', async () => {
    const [first] = await rows<{
      thread: string;
      room_id: string;
      project_id: string;
      about: string;
    }>(sql`
      SELECT thread, room_id, project_id, input -> 'ownerNotice' ->> 'projectId' AS about FROM support_actions WHERE kind = 'message_in'
       AND input -> 'ownerNotice' ->> 'kind' = 'stale-issues' LIMIT 1`);
    await db.execute(
      sql`UPDATE issues SET created_at = now() - interval '31 hours' WHERE id = ${rw.state.issueId}::uuid`,
    );
    expect(await tellStaleIssues(new Date(Date.now() + 120_000))).toBe(0);
    const thread = `${first?.thread.slice(0, first.thread.lastIndexOf(':') + 1)}abcdef012345`;
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
      VALUES (${first?.room_id}::uuid, ${first?.project_id}::uuid, ${thread}, 'message_in', 'core',
              ${JSON.stringify({ ownerNotice: { kind: 'stale-issues', lines: ['x'], projectId: first?.about } })}::jsonb, ${thread})`);
    // the master that answered the first prompt is gone; its successor holds no memory of it
    await db.execute(sql`UPDATE personal_access_tokens SET name = 'master-gone', revoked_at = now()
      WHERE user_id = ${master.userId}::uuid AND name = 'master'`);
    master = await supportMaster(w.projectId);
    const url = `/api/projects/${w.projectId}/support/session/check-results`;
    const res = await api(master.token, 'POST', url, {
      check: thread,
      finding: 'the same digest again',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.posted).toBeNull();
    expect(
      w.stand.linesIn(rw.state.ops).filter((l) => l.text.includes('the same digest again')),
    ).toHaveLength(0);
    const [row] = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions WHERE kind = 'check_posted' AND thread LIKE 'check:stale-issues-%'`);
    expect(row?.n).toBe(1);
    await db.execute(sql`UPDATE support_actions SET created_at = created_at - interval '25 hours'
      WHERE kind = 'message_in' AND thread LIKE 'check:stale-issues-%'`);
    const next = `${first?.thread.slice(0, first.thread.lastIndexOf(':') + 1)}fedcba543210`;
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
      VALUES (${first?.room_id}::uuid, ${first?.project_id}::uuid, ${next}, 'message_in', 'core',
              ${JSON.stringify({ ownerNotice: { kind: 'stale-issues', lines: ['x'], projectId: first?.about } })}::jsonb, ${next})`);
    const day2 = await api(master.token, 'POST', url, {
      check: next,
      finding: 'a new day of silence',
    });
    expect(day2.status, JSON.stringify(day2.body)).toBe(200);
    expect(day2.body.posted, JSON.stringify(day2.body)).not.toBeNull();
  });
});

describe('an owner evening notice answered with no progress snapshot (ISS-2287 c57, FB-1864)', () => {
  const runs =
    'Scheduled agent runs, last 24h: 1 of 1 took an action (100%); 8 scheduled reads found no change and woke no agent';
  const quoted = 'Scheduled runs completed: 100% (1 of 1); 8 scheduled reads found no change.';
  const unavailable =
    'Progress figures are unavailable tonight. What is done:\n1. The login fix is live.\n2. The export page is back.';
  const evening = async (suffix: string) => {
    const [first] = await rows<{ room_id: string; project_id: string; about: string }>(sql`
      SELECT room_id, project_id, input -> 'ownerNotice' ->> 'projectId' AS about FROM support_actions
       WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'stale-issues' LIMIT 1`);
    const thread = `check:owner-evening-${rw.state.slug}:${suffix}`;
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
      VALUES (${first?.room_id}::uuid, ${first?.project_id}::uuid, ${thread}, 'message_in', 'core',
              ${JSON.stringify({ ownerNotice: { kind: 'owner-evening', lines: [runs], projectId: first?.about } })}::jsonb, ${thread})`);
    return thread;
  };
  const url = () => `/api/projects/${w.projectId}/support/session/check-results`;

  it('posts the figures its notice handed the master, and refuses a completion figure of its own', async () => {
    const check = await evening('c57000000001');
    const own = await api(master.token, 'POST', url(), { check, finding: "We're 87% done today." });
    expect(own.status, JSON.stringify(own.body)).toBe(422);
    expect(JSON.stringify(own.body)).toContain('progress-figures-match');
    const said = await api(master.token, 'POST', url(), { check, finding: quoted });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
    expect(said.body.posted).not.toBeNull();
  });

  it('posts a draft saying the figures are unavailable, its list numbers stating no count', async () => {
    const check = await evening('c57000000002');
    const res = await api(master.token, 'POST', url(), { check, finding: unavailable });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.posted).not.toBeNull();
  });
});

describe('a master check answer and its edit screen permission talk by one rule (ISS-2433 c3, FB-1942)', () => {
  const words = 'Tối nay: em chưa có quyền quản trị phòng này nên chưa mở được mục cài đặt.'; // i18n-allow: sid-sso master's own words (FB-1942)
  const edited = 'Cập nhật: em chưa có quyền quản trị phòng này, đã nhờ qua kênh kỹ thuật.'; // i18n-allow: the same claim, reworded in the edit
  const evening = async (suffix: string) => {
    const [first] = await rows<{ room_id: string; project_id: string; about: string }>(sql`
      SELECT room_id, project_id, input -> 'ownerNotice' ->> 'projectId' AS about FROM support_actions
       WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'stale-issues' LIMIT 1`);
    const thread = `check:owner-evening-${rw.state.slug}:${suffix}`;
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
      VALUES (${first?.room_id}::uuid, ${first?.project_id}::uuid, ${thread}, 'message_in', 'core',
              ${JSON.stringify({ ownerNotice: { kind: 'owner-evening', lines: ['Today: 1 ask, none slipped'], projectId: first?.about } })}::jsonb, ${thread})`);
    return thread;
  };
  const results = () => `/api/projects/${w.projectId}/support/session/check-results`;
  const editOf = (messageId: string, text: string) =>
    api(master.token, 'PATCH', `/api/projects/${w.projectId}/support/master-posts/${messageId}`, {
      text,
    });
  let posted = '';

  it('takes the words in the post and in its edit, in a room the master voices', async () => {
    const res = await api(master.token, 'POST', results(), {
      check: await evening('c3a000000001'),
      finding: words,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    posted = String(res.body.posted);
    const edit = await editOf(posted, edited);
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
  });

  it('refuses them in the post and in its edit alike, in a room no master voices', async () => {
    await db.execute(sql`
      UPDATE integration_bindings SET config = config - 'masterVoice' WHERE id = ${rw.state.opsBinding}::uuid`);
    const res = await api(master.token, 'POST', results(), {
      check: await evening('c3a000000002'),
      finding: words,
    });
    expect(JSON.stringify(res.body)).toContain('SUPPORT_PERMISSION_TALK');
    const edit = await editOf(posted, words);
    expect(JSON.stringify(edit.body)).toContain('SUPPORT_PERMISSION_TALK');
    await db.execute(sql`
      UPDATE integration_bindings SET config = config || ${JSON.stringify({ masterVoice: { projects: [] } })}::jsonb
       WHERE id = ${rw.state.opsBinding}::uuid`);
  });
});
