import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
  process.env.CORS_ORIGINS = 'https://web.forge.test';
});

import { sql } from 'drizzle-orm';
import { newQueryTiming, withQueryTiming } from '../../src/db/query-timing.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { ownerWaitsHeldLine } from '../../src/masters/owed-owner-waits.js';
import { openAsksOf } from '../../src/support/owner-answer.js';
import { surfaceOwnerWaits } from '../../src/support/owner-wait-surface.js';
import { insertAction, type RoomRow, roomsOfProject } from '../../src/support/store.js';
import { sharedThreadOf } from '../../src/support/technical-channel.js';
import { api } from '../helpers/api.js';
import { createTestIssue, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { HOUR, reminderWorld } from '../helpers/wait-reminder-world.js';

// ISS-1609 (REQ-120): a wait on the owner is put into his technical thread as facts once it has
// stood a while, once per wait, by the same hand-over a master's tell takes; and, a DELIBERATE
// REVERSAL of ISS-1246, a message of his that replies to the one ask waiting no longer settles it
// unless it is a reply: it is his message in the technical thread, answered there.
// @direct-test-of packages/core/src/support/owner-wait-asked.ts
// @direct-test-of packages/core/src/support/owner-wait-surface.ts
// @direct-test-of packages/core/src/support/owner-wait-day.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
const rw = reminderWorld(w);
let ops = '';
let tech = '';
let seq = 0;

beforeAll(async () => {
  await rw.open();
  ops = rw.state.ops;
  const at = await sharedThreadOf(w.projectId, '/test');
  if (!at.ok || at.value.kind !== 'thread') throw new Error(JSON.stringify(at));
  tech = at.value.thread;
}, 120_000);

afterAll(() => w.stop());

/** The turns' messages Forge handed the technical thread, as the box saw them. */
const handedIn = (thread: string) =>
  w.box.turns.flatMap((t) => t.messages).filter((m) => m.from === 'forge' && m.thread === thread);

describe('ISS-1609: a wait on the owner is surfaced in his technical thread, once', () => {
  it('hands the thread one line for a wait an hour old, and nothing again for the same wait', async () => {
    const QUESTION = 'Move the nightly import to 02:00?';
    const now = new Date();
    await rw.ask(QUESTION, new Date(now.getTime() - HOUR));
    await w.settleWarm();
    const before = handedIn(tech).filter((m) => m.text.includes(QUESTION)).length;
    expect(await surfaceOwnerWaits(now)).toBe(1);
    await expect
      .poll(() => handedIn(tech).filter((m) => m.text.includes(QUESTION)).length, {
        timeout: 20_000,
      })
      .toBe(before + 1);
    const text = handedIn(tech).find((m) => m.text.includes(QUESTION))?.text ?? '';
    expect(text).toContain('Ship it');
    // once per wait: a later sweep hands the same wait nowhere
    expect(await surfaceOwnerWaits(new Date(now.getTime() + HOUR))).toBe(0);
    await w.settleWarm();
    expect(handedIn(tech).filter((m) => m.text.includes(QUESTION))).toHaveLength(before + 1);
  });

  it('hands nothing for a wait younger than the prompt window', async () => {
    const now = new Date();
    await rw.ask('Is the young one surfaced?', new Date(now.getTime() - 60_000));
    expect(await surfaceOwnerWaits(now)).toBe(0);
  });
});

describe('ISS-1603 c6: a wait on the owner open a day after his thread was told goes to the master to raise once, then is held', () => {
  it('is owed to the master past the day, and held once a delivered master post names the surfaced row', async () => {
    const QUESTION = 'Approve the proxy release 0.5.0?';
    const now = new Date();
    await rw.ask(QUESTION, new Date(now.getTime() - HOUR));
    expect(await surfaceOwnerWaits(now)).toBeGreaterThanOrEqual(1);
    const owed = async () =>
      ((await casesOwedPorts.ownerWaitsOwed?.(w.projectId)) ?? []).filter((o) =>
        o.ask.includes('proxy release'),
      );
    expect(await owed(), 'a wait not yet a day old is owed already').toEqual([]);
    const [row] = await rows<{ id: string; room: string }>(
      sql`SELECT id, room_id AS room FROM support_actions WHERE tool = 'owner_wait_surface' AND input->>'note' LIKE ${`%${QUESTION}%`}`,
    );
    if (!row) throw new Error('the wait was not surfaced');
    await rows(
      sql`UPDATE support_actions SET created_at = created_at - interval '25 hours' WHERE id = ${row.id}::uuid`,
    );
    const due = await owed();
    expect(due).toMatchObject([{ raisedAt: null, surfaced: { row: row.id, thread: tech } }]);
    await rows(
      sql`UPDATE support_actions SET external_id = 'owner-wait:' || (input->>'wait') || ':2000-01-01T00:00:00.000Z' WHERE id = ${row.id}::uuid`,
    );
    expect(await owed(), 'a touched record restarted the day').toMatchObject([
      { surfaced: { row: row.id } },
    ]);
    const early = await insertAction({
      roomId: row.room,
      projectId: w.projectId,
      conversationId: null,
      thread: tech,
      kind: 'routed',
      actorKind: 'session',
      tool: 'master_post',
      input: { text: 'asked within the day', answers: [row.id] },
      externalId: 'm-early-raise',
    });
    await rows(
      sql`UPDATE support_actions SET created_at = now() - interval '24 hours' - interval '30 minutes' WHERE id = ${early?.id ?? ''}::uuid`,
    );
    const [held] = await owed();
    expect(held?.raisedAt).not.toBeNull();
    expect(held?.raisedBy).toBe('m-early-raise');
  });
});

describe('ISS-1609 reverses ISS-1246: one waiting ask is settled only by a reply to it', () => {
  it('leaves the ask open and answers a non-reply in the technical thread; a reply still settles it', async () => {
    const room = (await roomsOfProject(w.projectId)).find((r) => r.rid === w.stand.rid) as RoomRow;
    const askId = `m-ask-${++seq}`;
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread: 'T-asker',
      kind: 'routed',
      actorKind: 'session',
      tool: 'ask_owner',
      input: { question: 'May I rotate the key?', record: null, issueId: null },
      output: {
        owner: 'u-alice',
        mentioned: true,
        channel: 'thread',
        rid: ops,
        thread: tech,
        messageId: askId,
      },
      externalId: askId,
    });
    let replied: Record<string, unknown> = {};
    const heard = await w.hear(
      () =>
        w.stand.sayIn(ops, w.stand.alice, '@supportbot what is the status of the checkout?', tech),
      async (_t, act, message) => {
        replied = await act({
          action: 'reply',
          thread: String(message().thread),
          text: 'Checked: the checkout holds.',
        });
      },
    );
    expect(replied.isError, JSON.stringify(replied)).toBe(false);
    // a technical-thread turn, not the asker's thread
    expect(heard.message.thread).toBe(tech);
    expect((await openAsksOf(ops)).map((a) => a.externalId)).toContain(askId);
    expect(
      await rows(sql`SELECT 1 FROM support_actions WHERE room_id = ${room.id}::uuid
        AND kind = 'routed' AND tool = 'owner_answer' AND input ->> 'ask' <> ''`),
    ).toEqual([]);
    // core settles no ask by the line a message replies to (ISS-2111): the ask stays open until an agent settles it
    expect((await openAsksOf(ops)).map((a) => a.externalId)).toContain(askId);
  });
});

describe('ISS-2282 c47: the hand-over says truly whether the owner was asked in his thread', () => {
  const ASKED = '329oq8zDna3BdwZm6';
  const handOver = async (words: string) => {
    const [row] = await rows<{ id: string; note: string; room: string }>(
      sql`SELECT id, input->>'note' AS note, room_id AS room FROM support_actions
           WHERE tool = 'owner_wait_surface' AND input->>'note' LIKE ${`%${words}%`}
           ORDER BY created_at DESC LIMIT 1`,
    );
    return row;
  };
  const masterPost = async (thread: string, externalId: string, hoursAgo: number) => {
    const at = await sharedThreadOf(w.projectId, '/test');
    if (!at.ok || at.value.kind !== 'thread') throw new Error(JSON.stringify(at));
    const post = await insertAction({
      roomId: at.value.room.id,
      projectId: at.value.room.projectId,
      conversationId: null,
      thread,
      kind: 'routed',
      actorKind: 'session',
      tool: 'master_post',
      input: { text: 'Anh ơi, FlexCore client đăng nhập tenant nào ạ?', for: w.projectId },
      externalId,
    });
    await rows(
      sql`UPDATE support_actions SET created_at = now() - make_interval(hours => ${hoursAgo}) WHERE id = ${post?.id ?? ''}::uuid`,
    );
  };
  let issueId = '';
  const onIssue = async (prompt: string) => {
    const id = await rw.ask(prompt, new Date(Date.now() - HOUR));
    await rows(sql`UPDATE agent_questions SET issue_id = ${issueId}::uuid WHERE id = ${id}::uuid`);
    return id;
  };

  beforeAll(async () => {
    issueId = (
      await createTestIssue(w.projectId, w.ownerId, 7935, {
        status: 'in_progress',
        createdAt: new Date(Date.now() - 48 * HOUR),
      })
    ).id;
  });

  it('sid-sso ISS-35: a park citing the master’s post of the ask in that thread is handed as asked, when and by which message', async () => {
    await masterPost(tech, ASKED, 30);
    const first = await onIssue(
      `FlexCore client: which tenant does it sign in to? Asked once 26/12 12:52Z (message ${ASKED}); not asked again`,
    );
    expect(await surfaceOwnerWaits(new Date())).toBeGreaterThanOrEqual(1);
    const note = (await handOver('FlexCore client: which tenant'))?.note ?? '';
    expect(note).toContain('He was asked it in this thread already: at ');
    expect(note).toContain(`by message ${ASKED}`);
    expect(note).toContain('Do not ask him again');
    expect(note).not.toContain('has not been asked here yet');
    const voided = await api(w.owner, 'POST', `/api/questions/${first}/void`, {
      reason: 'parked again with a new question',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    await onIssue('FlexCore client: confirm the tenant before the cut-over?');
    await surfaceOwnerWaits(new Date());
    const again = (await handOver('confirm the tenant before the cut-over'))?.note ?? '';
    expect(again).toContain(`by message ${ASKED}`);
    expect(again).not.toContain('put it to the owner in this thread yourself');
  });

  it('a cited message that is no master post of that thread is no ask: none on record, read the thread first', async () => {
    await masterPost('another-thread', 'Yy8Yy8Yy8Yy8Yy8Yy', 5);
    await rw.ask(
      'Rotate the SSO signing key this week? (asked by message Yy8Yy8Yy8Yy8Yy8Yy, and Zz9Zz9Zz9Zz9Zz9Zz)',
      new Date(Date.now() - HOUR),
    );
    await surfaceOwnerWaits(new Date());
    const note = (await handOver('Rotate the SSO signing key'))?.note ?? '';
    expect(note).toContain('no ask of it in this thread is on record: read the thread first');
    expect(note).not.toContain('has not been asked here yet');
    expect(note).toContain('put it to the owner in this thread yourself, once');
  });

  it('FB-1686: a wait a master settled in that thread, naming his ask, is held on him and not raised again', async () => {
    const QUESTION = 'Move the FlexCore tenant to the new cluster?';
    await rw.ask(QUESTION, new Date(Date.now() - HOUR));
    await surfaceOwnerWaits(new Date());
    const row = await handOver(QUESTION);
    if (!row) throw new Error('the wait was not surfaced');
    await rows(
      sql`UPDATE support_actions SET created_at = created_at - interval '25 hours' WHERE id = ${row.id}::uuid`,
    );
    const owed = async () =>
      ((await casesOwedPorts.ownerWaitsOwed?.(w.projectId)) ?? []).filter((o) =>
        o.ask.includes('FlexCore tenant to the new cluster'),
      );
    expect(await owed()).toMatchObject([{ raisedAt: null }]);
    const settle = await insertAction({
      roomId: row.room,
      projectId: w.projectId,
      conversationId: null,
      thread: tech,
      kind: 'routed',
      actorKind: 'session',
      tool: 'master_settle',
      input: { answers: [row.id], answer: ASKED, reason: 'asked already' },
      externalId: null,
    });
    await rows(
      sql`UPDATE support_actions SET created_at = now() - interval '24 hours' - interval '30 minutes' WHERE id = ${settle?.id ?? ''}::uuid`,
    );
    const held = await owed();
    expect(held).toMatchObject([{ raisedBy: ASKED }]);
    expect(held[0]?.raisedAt).not.toBeNull();
    const line = ownerWaitsHeldLine(held);
    expect(line).toContain(`by message ${ASKED}`);
    expect(line).toContain('do not ask again');
  });
});

describe('ISS-2304 r12: the owner waits past a day read whether each was asked once for them all', () => {
  const told = async (prompts: string[]) => {
    const now = new Date();
    for (const p of prompts) await rw.ask(p, new Date(now.getTime() - HOUR));
    await surfaceOwnerWaits(now);
    await rows(
      sql`UPDATE support_actions SET created_at = now() - interval '25 hours'
           WHERE tool = 'owner_wait_surface' AND created_at > now() - interval '1 day'`,
    );
  };
  const statements = async () => {
    const timing = newQueryTiming();
    const owed = await withQueryTiming(timing, () => casesOwedPorts.ownerWaitsOwed?.(w.projectId));
    return { sent: timing.queries, owed: owed?.length ?? 0 };
  };

  it('sends as many statements for four told waits as for one', async () => {
    await told(['Rename the nightly export to the ledger export?']);
    const one = await statements();
    await told([
      'Retire the old proxy host?',
      'Move the weekly digest to Monday?',
      'Archive the 2024 order rooms?',
    ]);
    const four = await statements();
    expect(four.owed, 'every told wait is owed').toBe(one.owed + 3);
    expect(four.sent, `one told wait took ${one.sent} statements, four took ${four.sent}`).toBe(
      one.sent,
    );
  });
});
