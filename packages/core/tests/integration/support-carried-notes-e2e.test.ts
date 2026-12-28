import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import {
  carryCoreNotesToMasters,
  carryDroppedNotesToMasters,
  moveCheckNoticesToTheirProjects,
} from '../../src/support/master-voice-notes.js';
import { UNANSWERED_ASKS_TOOL } from '../../src/support/master-voice-asked.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { escalateStaleNotes, STALE_NOTES_TOOL } from '../../src/support/master-voice-stale.js';
import { OWNER_WAIT_TOOL } from '../../src/support/owner-wait-surface.js';
import { roomById } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-notes.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-voice-stale.ts
// @direct-test-of packages/core/src/support/master-voice-reach.ts
// @direct-test-of packages/core/src/support/thread-answer.ts
//
// ISS-1965 (the ISS-1885 carry fix, 0de5c27b95): a carried note counted only a room post as its answer,
// had no age limit, and was owed to the master of every room record that held a copy. Seen on forge-dev:
// questions answered with support.answer_question stayed overdue, a morning check answered with
// support.check_result was owed to three masters, and notes 21 to 26 days old stayed owed.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let A = ''; // the home project of the first record
let B = ''; // a second project binding the same chat room
let recA = '';
let recB = '';
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ago = (ms: number) => new Date(Date.now() - ms);

/** A fact core recorded on one room record for a thread, waiting for a turn a converted room never starts. */
async function note(room: string, thread: string, text: string, at: Date): Promise<string> {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id, created_at)
        VALUES (${room}::uuid, (SELECT project_id FROM support_rooms WHERE id = ${room}::uuid), ${thread}, 'message_in', 'core',
                ${JSON.stringify({ note: text })}::jsonb, ${`note:${room}:${text}`}, ${sqlTimestamp(at)})
        RETURNING id`,
  );
  return String(r?.id);
}

/** What answers a thread without posting in the room, recorded the way the agent's own acts record it. */
async function answered(
  room: string,
  thread: string,
  how: 'answer_question' | 'check_result' | 'case_say' | 'master_post',
  at: Date = new Date(),
) {
  const shape = {
    answer_question: sql`'routed', 'session', 'answer_question'`,
    check_result: sql`'check_result', 'session', NULL`,
    case_say: sql`'operation', 'session', 'case_say'`,
    master_post: sql`'routed', 'session', 'master_post'`,
  }[how];
  await db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${room}::uuid, (SELECT project_id FROM support_rooms WHERE id = ${room}::uuid), ${thread}, ${shape}, '{"text":"x"}'::jsonb, ${sqlTimestamp(at)})`,
  );
}

const carry = async () => {
  const ids = [];
  for (const id of [recA, recB])
    ids.push(...(await carryCoreNotesToMasters((await roomById(id)) as never)));
  return ids;
};
const owedTexts = async (p: string) => (await roomMessagesOwed(p)).map((m) => m.text).sort();
const clear = () =>
  db.execute(sql`DELETE FROM support_actions WHERE room_id IN (${recA}::uuid, ${recB}::uuid)`);
const row = async (id: string) =>
  (
    await rows<{ delivered_at: Date | null; output: Record<string, unknown> | null }>(
      sql`SELECT delivered_at, output FROM support_actions WHERE id = ${id}::uuid`,
    )
  )[0];

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  A = w.projectId;
  const [home] = await rows<{ org_id: string; slug: string }>(
    sql`SELECT org_id, slug FROM projects WHERE id = ${A}::uuid`,
  );
  B = (await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'Sid Desk' })).id;
  await db.execute(sql`UPDATE projects SET slug = 'sid-desk' WHERE id = ${B}::uuid`);
  await addProjectMember(B, w.ownerId, 'owner');
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  const second = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Support bot of sid-desk',
    config: { serverUrl: chat.serverUrl },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: B,
        role: 'service',
        target: {
          provider: 'rocketchat',
          rids: [chat.rid],
          support: { readers: 'users', answers: 'mentions' },
          masterVoice: { projects: ['sid-desk'] },
        },
      },
    ],
  });
  expect(second.status, JSON.stringify(second.body)).toBe(201);
  await settleOutbox();
  const idOf = async (p: string) => {
    for (let i = 0; i < 60; i++) {
      const [r] = await rows<{ id: string }>(
        sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${p}::uuid`,
      );
      if (r) return r.id;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new Error(`no room record of ${p}`);
  };
  recA = await idOf(A);
  recB = await idOf(B);
}, 150_000);

afterAll(() => w.stop());

describe('criterion 1: any recorded answer closes a carried note', () => {
  for (const how of ['answer_question', 'check_result', 'case_say', 'master_post'] as const) {
    it(`a note answered by ${how} (nothing posted in the room) is not carried and not owed`, async () => {
      await clear();
      const id = await note(recA, `ANS-${how}`, `result for ${how}`, ago(5 * 60 * MIN));
      await answered(recA, `ANS-${how}`, how);
      expect(await carry()).toEqual([]);
      expect((await row(id))?.output?.voiced).toBeUndefined();
      expect(await owedTexts(A)).toEqual([]);
    });
  }

  it('a carried note is no longer owed once such an answer is recorded', async () => {
    await clear();
    const id = await note(recA, 'LATE-ANS', 'a result carried first', ago(5 * 60 * MIN));
    expect(await carry()).toEqual([id]);
    expect(await owedTexts(A)).toEqual(['a result carried first']);
    await answered(recA, 'LATE-ANS', 'check_result');
    expect(await owedTexts(A)).toEqual([]);
  });

  it('a note dropped by the 2 hour bound and answered by answer_question is not carried back', async () => {
    await clear();
    const id = await note(recA, 'DROP-ANS', 'a dropped result', ago(5 * 60 * MIN));
    await db.execute(
      sql`UPDATE support_actions SET delivered_at = now(), output = ${JSON.stringify({ dropped: { why: 'it waited more than 2 hours with no turn answering it', at: new Date().toISOString() } })}::jsonb WHERE id = ${id}::uuid`,
    );
    await answered(recA, 'DROP-ANS', 'answer_question');
    expect(await carryDroppedNotesToMasters()).toEqual([]);
    expect(await owedTexts(A)).toEqual([]);
  });
});

describe('ISS-1980: a question hand-off note is owed only while its question is open', () => {
  /** A parked question with `rounds` rounds and this status, and its hand-off note on the home record. */
  async function handed(status: string, rounds: number, round: number): Promise<string> {
    const steps = Array.from({ length: rounds }, (_, i) => ({
      round: i + 1,
      prompt: 'which way?',
      askedAt: new Date().toISOString(),
      answerShape: 'free_text',
      needed: 'x',
    }));
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps, about)
          VALUES (gen_random_uuid(), ${A}::uuid, ${status}, 'human', ${JSON.stringify(steps)}::jsonb, '{}'::jsonb)
          RETURNING id`,
    );
    const thread = `question-${q?.id}-${round}`;
    const id = await note(recA, thread, `hand-off ${status}/${rounds}/${round}`, ago(60 * MIN));
    await db.execute(
      sql`UPDATE support_actions SET input = ${JSON.stringify({ note: `hand-off ${status}/${rounds}/${round}`, forgeQuestion: q?.id, round })}::jsonb WHERE id = ${id}::uuid`,
    );
    return id;
  }

  it('lists the note of a question still open, and not that of one answered on the record', async () => {
    await clear();
    await handed('open', 1, 1);
    await handed('answered', 1, 1);
    await handed('void', 1, 1);
    await carry();
    expect(await owedTexts(A)).toEqual(['hand-off open/1/1']);
  });

  it('does not list the note of an earlier round once a later round was asked', async () => {
    await clear();
    await handed('open', 2, 1);
    await carry();
    expect(await owedTexts(A)).toEqual([]);
  });
});

describe('criterion 2: a note past the bound is put to the owner, never silently dropped', () => {
  it('is not carried to a master, and stays owed where its project has no technical thread to be put in', async () => {
    await clear();
    const id = await note(recA, 'OLD-1', 'a result 25 days old', ago(25 * DAY));
    expect(await carry()).toEqual([]);
    expect((await row(id))?.output?.voiced).toBeUndefined();
    // carried before the bound existed: the 21 to 26 day old notes of the field
    await db.execute(
      sql`UPDATE support_actions SET output = ${JSON.stringify({ voiced: { projects: [A], basis: 'only' } })}::jsonb WHERE id = ${id}::uuid`,
    );
    expect(await owedTexts(A)).toEqual(['a result 25 days old']);
    // no operations room is bound in this world: nothing was put to anyone, so it is not let go
    expect(await escalateStaleNotes()).toEqual([]);
    expect(await owedTexts(A)).toEqual(['a result 25 days old']);
  });

  it('leaves the owed list with a record of the escalation, once, where the technical thread takes it', async () => {
    await clear();
    const id = await note(recA, 'OLD-2', 'another result 25 days old', ago(25 * DAY));
    await db.execute(
      sql`UPDATE support_actions SET output = ${JSON.stringify({ voiced: { projects: [A], basis: 'only' } })}::jsonb WHERE id = ${id}::uuid`,
    );
    await w.bindSharedRoom({ settle: false });
    expect(await escalateStaleNotes()).toEqual([id]);
    const marked = await row(id);
    expect(marked?.output?.escalated).toMatchObject({ to: 'owner' });
    expect(await owedTexts(A)).toEqual([]);
    const digests = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE tool = 'stale_notes_escalation' AND input->'notes' @> to_jsonb(${id}::text)`,
    );
    expect(digests[0]?.n).toBe(1);
    // once: a second pass finds it marked
    expect(await escalateStaleNotes()).toEqual([]);
  });

  it('keeps a six day old note owed and a note past a week off the list only once escalated', async () => {
    await clear();
    await note(recA, 'YOUNG', 'six days old', ago(6 * DAY));
    expect(await carry()).toHaveLength(1);
    expect(await owedTexts(A)).toEqual(['six days old']);
    expect(await escalateStaleNotes()).toEqual([]);
  });
});

describe('criterion 3: a note is owed to the master of the project whose thread it is', () => {
  it('owes a note two room records hold to sid-desk alone, where sid-desk posted last in its thread', async () => {
    await clear();
    await answered(recB, 'P1', 'master_post', ago(3 * 60 * MIN)); // sid-desk's master posted in the thread
    const text = 'morning check of the thread P1';
    await note(recA, 'P1', text, ago(60 * MIN));
    await note(recB, 'P1', text, ago(60 * MIN));
    expect((await carry()).length).toBe(2);
    expect(await owedTexts(B)).toEqual([text]);
    expect(await owedTexts(A)).toEqual([]);
  });

  it('owes a note only the other record holds to the thread project too, not to the record it sits on', async () => {
    await clear();
    await answered(recB, 'P2', 'master_post', ago(3 * 60 * MIN));
    await note(recA, 'P2', 'held on the home record only', ago(60 * MIN));
    await carry();
    expect(await owedTexts(B)).toEqual(['held on the home record only']);
    expect(await owedTexts(A)).toEqual([]);
  });
});

describe('criterion 4: running the carry twice owes each note once', () => {
  it('carries and wakes once however often it runs', async () => {
    await clear();
    const text = 'result of a followed item';
    const ids = [
      await note(recA, 'R1', text, ago(60 * MIN)),
      await note(recB, 'R1', text, ago(60 * MIN)),
    ];
    const first = await carry();
    expect(first.sort()).toEqual([...ids].sort());
    expect(await carry()).toEqual([]);
    expect(await carryDroppedNotesToMasters()).toEqual([]);
    const owed = [...(await owedTexts(A)), ...(await owedTexts(B))];
    expect(owed).toEqual([text]);
    const [wakes] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' IN (${sql.join(
        ids.map((i) => sql`${i}`),
        sql`, `,
      )})`,
    );
    expect(wakes?.n).toBe(1);
  });
});

/** A note with extra input fields, as the hand-overs record them (`case`, `report`, `tell`). */
async function noteWith(room: string, thread: string, text: string, extra: object, at: Date) {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id, created_at)
        VALUES (${room}::uuid, (SELECT project_id FROM support_rooms WHERE id = ${room}::uuid), ${thread}, 'message_in', 'core',
                ${JSON.stringify({ note: text, ...extra })}::jsonb, ${`note:${room}:${text}:${Math.random()}`}, ${sqlTimestamp(at)})
        RETURNING id`,
  );
  return String(r?.id);
}
const caseIn = async (state: 'open' | 'resolved') => {
  const [c] = await rows<{ id: string }>(
    sql`INSERT INTO cases (project_id, title, state, opened_by_role, outcome, resolved_at)
        VALUES (${A}::uuid, 'a case', ${state}, 'master', ${state === 'resolved' ? 'done' : null}, ${state === 'resolved' ? sql`now()` : null})
        RETURNING id`,
  );
  return String(c?.id);
};

describe('criterion 5: a fact of a resolved case, or one that asks nothing, is never carried or owed', () => {
  it('does not carry the answer of a resolved case, and carries that of an open one', async () => {
    await clear();
    const done = await caseIn('resolved');
    const open = await caseIn('open');
    await noteWith(recA, 'C1', 'Case closed: thanks, all done', { case: done }, ago(60 * MIN));
    const live = await noteWith(
      recA,
      'C2',
      'Case still open has its answer',
      { case: open },
      ago(60 * MIN),
    );
    expect(await carry()).toEqual([live]);
    expect(await owedTexts(A)).toEqual(['Case still open has its answer']);
  });

  it('does not owe an already carried note whose case was resolved afterwards', async () => {
    await clear();
    const c = await caseIn('open');
    await noteWith(recA, 'C3', 'answer of a case', { case: c }, ago(60 * MIN));
    await carry();
    expect(await owedTexts(A)).toEqual(['answer of a case']);
    await db.execute(
      sql`UPDATE cases SET state = 'resolved', outcome = 'ok', resolved_at = now() WHERE id = ${c}::uuid`,
    );
    expect(await owedTexts(A)).toEqual([]);
  });

  it('does not carry or owe a fact that asks nothing (a report, a fact core states of itself)', async () => {
    await clear();
    await noteWith(recA, 'Q1', 'daily review for relay', { report: 'daily-review' }, ago(60 * MIN));
    await noteWith(recA, 'Q2', 'the limit was reached', { tell: 'core' }, ago(60 * MIN));
    expect(await carry()).toEqual([]);
    expect(await owedTexts(A)).toEqual([]);
  });
});

describe('criterion 6: one fact is owed once for a thread', () => {
  it('owes two notes of the same words in one thread once, carried or already carried', async () => {
    await clear();
    const same = 'result of the followed item';
    const [x, y] = [
      await noteWith(recA, 'D1', same, {}, ago(60 * MIN)),
      await noteWith(recA, 'D1', same, {}, ago(59 * MIN)),
    ];
    expect((await carry()).length).toBe(2);
    expect(await owedTexts(A)).toEqual([same]);
    // rows an earlier carry already wrote twice, each with its own block, are still one wait
    await db.execute(
      sql`UPDATE support_actions SET output = ${JSON.stringify({ voiced: { projects: [A], basis: 'only' } })}::jsonb WHERE id IN (${x}::uuid, ${y}::uuid)`,
    );
    expect(await owedTexts(A)).toEqual([same]);
  });
});

describe('ISS-2288 (FB-1526): a check notice is owed to the master of the project its check-results route names', () => {
  let C = '';
  beforeAll(async () => {
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${A}::uuid`,
    );
    C = (await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'Get Content' }))
      .id;
  });
  const notice = (thread: string, extra: object, at: Date) =>
    noteWith(
      recA,
      thread,
      `Owner notice for Get Content: answer at POST /api/projects/${C}/support/session/check-results`,
      extra,
      at,
    );

  it('carries an owner notice and a morning reminder of another project to that project, never to the room clarifier', async () => {
    await clear();
    await notice(
      'check:stale-issues-getcontent:0bd7',
      { ownerNotice: { kind: 'stale', lines: ['x'], projectId: C } },
      ago(30 * MIN),
    );
    await noteWith(
      recA,
      'check:wait-reminder-getcontent:2026-12-26',
      'Morning reminder for Get Content',
      { reminder: { projectId: C, slug: 'gc', route: 'thread', waits: [] } },
      ago(20 * MIN),
    );
    expect((await carry()).length).toBe(2);
    expect((await owedTexts(C)).length).toBe(2);
    expect(await owedTexts(A)).toEqual([]);
  });

  it('moves a notice already carried to the clarifier to its project once, keeping its row and its age', async () => {
    await clear();
    const at = ago(101 * 60 * MIN + 5 * MIN);
    const id = await notice(
      'check:idle-master-gc:a32c',
      { ownerNotice: { kind: 'idle', lines: ['x'], projectId: C } },
      at,
    );
    await db.execute(
      sql`UPDATE support_actions SET delivered_at = now(), output = ${JSON.stringify({ voiced: { projects: [A], basis: 'clarifier' } })}::jsonb WHERE id = ${id}::uuid`,
    );
    expect(await moveCheckNoticesToTheirProjects()).toEqual([id]);
    expect(await moveCheckNoticesToTheirProjects()).toEqual([]);
    const moved = await rows<{
      created_at: string;
      voiced: { projects: string[]; movedFrom: string[] };
    }>(
      sql`SELECT created_at, output->'voiced' AS voiced FROM support_actions WHERE id = ${id}::uuid`,
    );
    expect(moved[0]?.voiced.projects).toEqual([C]);
    expect(moved[0]?.voiced.movedFrom).toEqual([A]);
    expect(new Date(String(moved[0]?.created_at)).getTime()).toBe(at.getTime());
  });

  it('moves a notice recorded before notices held a project by the check it names, and leaves one naming no project', async () => {
    await clear();
    const [c] = await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${C}::uuid`);
    const old = async (slug: string, thread: string) => {
      const id = await notice(
        thread,
        { check: `stale-issues-${slug}`, ownerNotice: { kind: 'stale-issues', lines: ['x'] } },
        ago(60 * MIN),
      );
      await db.execute(
        sql`UPDATE support_actions SET delivered_at = now(), output = ${JSON.stringify({ voiced: { projects: [A], basis: 'clarifier' } })}::jsonb WHERE id = ${id}::uuid`,
      );
      return id;
    };
    const named = await old(String(c?.slug), 'check:stale-issues-old:cbb1');
    await old('no-such-project', 'check:stale-issues-gone:cbb2');
    expect(await moveCheckNoticesToTheirProjects()).toEqual([named]);
    expect((await owedTexts(C)).length).toBe(1);
    expect((await owedTexts(A)).length).toBe(1);
  });
});

describe('ISS-2327 c5 (FB-1633): a fact recorded for a named project is owed to that project, never guessed from its words', () => {
  let C = '';
  let slugA = '';
  beforeAll(async () => {
    const [home] = await rows<{ org_id: string; slug: string }>(
      sql`SELECT org_id, slug FROM projects WHERE id = ${A}::uuid`,
    );
    slugA = String(home?.slug);
    C = (await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'Get Content' }))
      .id;
    await db.execute(sql`UPDATE projects SET slug = 'getcontent' WHERE id = ${C}::uuid`);
  });
  // the 2026-12-27 notice: the link's address names the room's home project before the project it is for
  const waitText = () =>
    `A wait on the owner has stood a while, and no ask of it in this thread is on record.\n1. Approve the serp key — https://${slugA}-dev.sidcorp.co/projects/getcontent/approvals`;
  const ownerWait = (thread: string, at: Date, extra: object = {}) =>
    noteWith(recA, thread, waitText(), { wait: `q-${thread}`, round: 1, for: C, ...extra }, at);
  const tool = (id: string, name: string) =>
    db.execute(sql`UPDATE support_actions SET tool = ${name} WHERE id = ${id}::uuid`);
  const wakesOf = async (id: string) =>
    (
      await rows<{ project: string }>(
        sql`SELECT payload->>'projectId' AS project FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' = ${id}`,
      )
    ).map((r) => r.project);
  const misplaced = async (thread: string, at: Date) => {
    const id = await ownerWait(thread, at);
    await tool(id, OWNER_WAIT_TOOL);
    await db.execute(
      sql`UPDATE support_actions SET delivered_at = now(), output = ${JSON.stringify({ voiced: { projects: [A], basis: 'named' } })}::jsonb WHERE id = ${id}::uuid`,
    );
    return id;
  };

  it('owes the owner-wait notice of Technical · GetContent, a thread no master posted in, to getcontent and not to the home project', async () => {
    await clear();
    const id = await ownerWait('Technical · GetContent', ago(10 * MIN));
    await tool(id, OWNER_WAIT_TOOL);
    // a followed item's result recorded for getcontent's promise, its words naming sid-desk first
    const promised = await noteWith(
      recA,
      'Technical · GetContent',
      'sid-desk asked: getcontent ISS-9 reached production',
      { for: C },
      ago(9 * MIN),
    );
    expect((await carry()).sort()).toEqual([id, promised].sort());
    expect((await owedTexts(C)).length).toBe(2);
    expect(await owedTexts(A)).toEqual([]);
    expect(await owedTexts(B)).toEqual([]);
    expect(await wakesOf(id)).toEqual([C]);
    expect(await wakesOf(promised)).toEqual([C]);
  });

  it('owes a notice for the room’s own project to it, whatever project its words name first', async () => {
    await clear();
    const id = await noteWith(
      recA,
      'Technical · Home',
      'Unanswered asks of sid-desk’s room, recorded for this project',
      { asks: ['x'] },
      ago(10 * MIN),
    );
    await tool(id, UNANSWERED_ASKS_TOOL);
    const stale = await noteWith(recA, 'Technical · Home', 'sid-desk notes past a week', {}, ago(9 * MIN));
    await tool(stale, STALE_NOTES_TOOL);
    expect((await carry()).length).toBe(2);
    expect((await owedTexts(A)).length).toBe(2);
    expect(await owedTexts(B)).toEqual([]);
  });

  it('moves a notice still owed to the wrong master to its project, keeping its age, and wakes only that master', async () => {
    await clear();
    const at = ago(3 * 60 * MIN);
    const id = await misplaced('Technical · GetContent 2', at);
    expect(await moveCheckNoticesToTheirProjects()).toEqual([id]);
    expect(await moveCheckNoticesToTheirProjects()).toEqual([]);
    expect(await owedTexts(A)).toEqual([]);
    const [owed] = await roomMessagesOwed(C);
    expect(owed?.id).toBe(id);
    expect(owed?.createdAt.getTime()).toBe(at.getTime());
    expect(await wakesOf(id)).toEqual([C]);
  });

  it('leaves a misplaced notice already answered in its thread, or one whose question was settled, where it is, raising nobody', async () => {
    await clear();
    const answeredId = await misplaced('Technical · GetContent 3', ago(3 * 60 * MIN));
    await answered(recA, 'Technical · GetContent 3', 'master_post', ago(2 * 60 * MIN));
    const settledId = await misplaced('Technical · GetContent 4', ago(3 * 60 * MIN));
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps, about)
          VALUES (gen_random_uuid(), ${C}::uuid, 'answered', 'human', '[]'::jsonb, '{}'::jsonb) RETURNING id`,
    );
    await db.execute(
      sql`UPDATE support_actions SET input = jsonb_set(input, '{wait}', to_jsonb(${String(q?.id)}::text)) WHERE id = ${settledId}::uuid`,
    );
    const resolved = await caseIn('resolved');
    const caseId = await misplaced('Technical · GetContent 5', ago(3 * 60 * MIN));
    await db.execute(
      sql`UPDATE support_actions SET input = jsonb_set(input, '{wait}', to_jsonb(${`case:${resolved}`}::text)) WHERE id = ${caseId}::uuid`,
    );
    expect(await moveCheckNoticesToTheirProjects()).toEqual([]);
    expect(await owedTexts(C)).toEqual([]);
    for (const id of [answeredId, settledId, caseId]) expect(await wakesOf(id)).toEqual([]);
  });
});
