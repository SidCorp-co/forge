import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { ownerAskSummaryOf, projectsWithOwnerAsks } from '../../src/support/owner-ask-summary.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/untracked-take.ts
// @direct-test-of packages/core/src/support/owner-ask-summary.ts
// @direct-test-of packages/core/src/support/master-post-answer.ts
// @direct-test-of packages/core/src/support/master-draft-check.ts
// ISS-1855 c4: an ask the receiver placed as a wait, taken by a master's post with no mark, promise or record, reaches
// the owner's evening message; the draft check and the post's answer say so, and name the call that closes a finished one.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
let seq = 0;
const MIN = 60_000;

async function placedAsk(thread: string, kind = 'wait', state = 'open'): Promise<string> {
  const n = ++seq;
  const created = new Date(Date.now() - 30 * MIN);
  const [row] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'member', 'u-owner', 'the owner',
                ${JSON.stringify({ text: 'Make the mailbox answer the customer too.' })}::jsonb,
                ${JSON.stringify({ voiced: { projects: [w.projectId], basis: 'placed' }, receiver: { state: 'placed', attempt: 1 } })}::jsonb,
                ${`take-${n}`}, ${sqlTimestamp(created)}, ${sqlTimestamp(created)}) RETURNING id`,
  );
  await placeMessage(String(row?.id), [w.projectId], { kind, state });
  return String(row?.id);
}

const project = (path: string) => `/api/projects/${w.projectId}/support/${path}`;
const post = (body: Record<string, unknown>) =>
  api(w.owner, 'POST', project('master-posts'), { rid: chat.rid, ...body });
const unrecordedLines = async () =>
  ((await ownerAskSummaryOf(w.projectId, new Date()))?.body ?? '')
    .split('\n')
    .filter((l) => l.includes('has no record'));

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  const [r] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  roomId = String(r?.id);
}, 120_000);

afterAll(async () => {
  await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
  await w.stop();
});

describe('an ask a master takes unmarked (REQ-130 BC-4, ISS-1855 c4)', () => {
  let conversationCall: { path: string; body: Record<string, unknown> } | null = null;

  it('is named by the draft check and the post answer, and the evening message lists it with no record', async () => {
    const thread = await chat.say(chat.bob, 'Anh muốn mailbox trả lời cả khách hàng.');
    const ask = await placedAsk(thread);
    expect(await ownerAskSummaryOf(w.projectId, new Date())).toBeNull();

    const drafted = await api(w.owner, 'POST', project('master-draft-checks'), {
      rid: chat.rid,
      thread,
      draft: 'I take it; the mailbox part goes in the next release.',
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(String(drafted.body.note)).toContain("the owner's evening message lists it");

    const took = await post({
      thread,
      text: 'I take it; the mailbox part goes in the next release.',
      answers: [ask],
    });
    expect(took.status, JSON.stringify(took.body)).toBe(201);
    const note = String(took.body.note);
    expect(note).toContain('`tookAsk`');
    expect(note).toContain(`naming thread ${thread}`);
    expect(note).toContain("the owner's evening message lists it");
    const call = note.match(/POST (\/api\/conversations\/\S+\/tree\/place) (\{.*?\}\]\})/);
    expect(call, note).not.toBeNull();
    conversationCall = { path: String(call?.[1]), body: JSON.parse(String(call?.[2])) };

    const lines = await unrecordedLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"Make the mailbox answer the customer too."');
    expect(lines[0]).toMatch(/answered there at \d\d:\d\d UTC/);
    const summary = await ownerAskSummaryOf(w.projectId, new Date());
    expect(summary?.title).toMatch(/1 slipped/);
    expect(await projectsWithOwnerAsks(new Date())).toContain(w.projectId);
  });

  it('lists no take marked with a promise, no fact point, no closed wait and none with a record beside it', async () => {
    const marked = await chat.say(chat.bob, 'Thêm báo cáo tuần nhé.');
    await placedAsk(marked);
    const kept = await post({
      thread: marked,
      text: 'I take it, today.',
      tookAsk: true,
      promise: { what: 'send the weekly report', dueInHours: 4 },
    });
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    expect(String(kept.body.note ?? '')).not.toContain('evening message lists it');

    const chatter = await chat.say(chat.bob, 'Cảm ơn nhé.');
    await placedAsk(chatter, 'fact');
    expect((await post({ thread: chatter, text: 'You are welcome.' })).status).toBe(201);

    const closed = await chat.say(chat.bob, 'Kiểm tra log giúp anh.');
    await placedAsk(closed, 'wait', 'closed');
    expect((await post({ thread: closed, text: 'Checked, all clean.' })).status).toBe(201);

    const recorded = await chat.say(chat.bob, 'Đổi tên miền giúp anh.');
    await placedAsk(recorded);
    expect((await post({ thread: recorded, text: 'I take it.' })).status).toBe(201);
    const due = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const record = await api(w.owner, 'POST', project('owner-asks'), {
      askedBy: 'the owner',
      source: `room thread ${recorded}`,
      what: 'move the domain',
      carriedBy: 'forge master',
      dueAt: due,
    });
    expect(record.status, JSON.stringify(record.body)).toBe(201);

    expect(await unrecordedLines()).toHaveLength(1);
  });

  it('leaves the list once the finished ask is closed with the call the answer named', async () => {
    expect(conversationCall).not.toBeNull();
    const closed = await api(
      w.owner,
      'POST',
      String(conversationCall?.path),
      conversationCall?.body as Record<string, unknown>,
    );
    expect(closed.status, JSON.stringify(closed.body)).toBeLessThan(300);
    expect(await unrecordedLines()).toHaveLength(0);
  });
});

describe('ISS-2288 c180: the evening message never repeats an ask whose work is done (FB-1918, REQ-130 BC-5)', () => {
  const runs =
    'Scheduled agent runs, last 24h: 4 of 7 took an action (57%); 3 scheduled reads found no change and woke no agent';

  it('the Agenfold evening: two open asks past due, their work done; settled, a draft saying only the runs share misses nothing', async () => {
    const ids: string[] = [];
    for (const [i, what] of [
      'ship the export fix to the customer',
      'move the nightly backup',
    ].entries()) {
      const made = await api(w.owner, 'POST', project('owner-asks'), {
        askedBy: 'chuongld',
        source: `Forge-Communicate thread ${i}`,
        what,
        carriedBy: 'agenfold master',
        dueAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      ids.push(String(made.body.id));
    }
    await db.execute(sql`UPDATE support_owner_asks
      SET due_at = '2026-12-30T10:00:00Z', last_update_at = '2026-12-30T08:00:00Z', created_at = '2026-12-30T07:00:00Z'
      WHERE id IN (${ids[0]}::uuid, ${ids[1]}::uuid)`);

    const summary = await ownerAskSummaryOf(w.projectId, new Date());
    const lines = (summary?.lines ?? []).filter((l) => ids.some((id) => l.includes(id)));
    // red before: the line carried no id, no source and no settling call
    expect(lines, JSON.stringify(summary)).toHaveLength(2);
    for (const [i, id] of ids.entries()) {
      const line = lines.find((l) => l.includes(`ask ${id}`)) ?? '';
      expect(line).toContain('past its due with no word since');
      expect(line).toContain(`from Forge-Communicate thread ${i};`);
      expect(line).toContain(`PATCH /api/projects/${w.projectId}/support/owner-asks/${id}`);
    }
    expect(summary?.body ?? '', 'the bell the owner reads names no id or call').not.toContain(
      'PATCH',
    );

    const thread = 'check:owner-evening-c180:000000000001';
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'core',
              ${JSON.stringify({ ownerNotice: { kind: 'owner-evening', lines: [...lines, runs], projectId: w.projectId } })}::jsonb, ${thread})`);
    const check = (draft: string) =>
      api(w.owner, 'POST', project('master-draft-checks'), { rid: chat.rid, thread, draft });
    const draft = 'Of 7 scheduled runs, 4 acted (57%); 3 woke nobody.';

    const open = String((await check(draft)).body.note);
    expect(open, 'an ask still open is still named').toContain('2 lines whose figures');

    const settled = await api(w.owner, 'PATCH', `${project('owner-asks')}/${ids[0]}`, {
      status: 'done',
      note: 'told in the Forge-Communicate thread on 2026-12-31',
    });
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    const one = String((await check(draft)).body.note);
    // red before: the check compared against the lines handed out, so a settled ask stayed missing
    expect(one).toContain('1 line whose figures');
    expect(one).toContain(ids[1]);
    expect(one).not.toContain(ids[0]);

    await api(w.owner, 'PATCH', `${project('owner-asks')}/${ids[1]}`, {
      status: 'done',
      note: 'told in the Forge-Communicate thread on 2026-12-31',
    });
    const none = String((await check(draft)).body.note);
    expect(none).not.toContain('whose figures the draft shows none of');
    const quiet = String((await check('All done today.')).body.note);
    expect(quiet, 'the runs share is still named').toContain('1 line whose figures');
    expect(quiet).toContain('Scheduled agent runs');
  });
});
