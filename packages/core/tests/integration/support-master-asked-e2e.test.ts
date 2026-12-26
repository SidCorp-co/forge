import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import {
  ASKED_NO_ANSWER_AFTER_MS,
  askedOf,
  escalateUnansweredAsks,
} from '../../src/support/master-voice-asked.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { SUPPORT_REST_CARDS } from '../../src/support/rest-cards.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { untilReceived } from '../helpers/support-receiver-turn.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-asked.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/master-post-matter.ts
// @direct-test-of packages/core/src/support/master-draft-check.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts
// @direct-test-of packages/core/src/support/rest-cards.ts
// @direct-test-of packages/core/src/support/room-agent-seat.ts
// @direct-test-of packages/core/src/cases/seat-absence.ts
// @direct-test-of packages/core/src/support/post-content.ts
//
// ISS-1985 criterion 4: a master asks the person in a thread other than the waiting message's own (a room's
// top level takes no post), so nothing answered that message's thread and every pass listed it overdue and
// asked again. A post naming the owed item in `asks` records it as asked and waiting.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const recorded = (ext: string) =>
  rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE external_id = ${ext} AND kind = 'message_in'`,
  );
const owed = async () => {
  const all = await roomMessagesOwed(w.projectId);
  const asked = await askedOf(all);
  return all.map((m) => ({ ...m, asked: asked.get(m.id) }));
};
/** The waiting message, written 3 hours ago, so it is past the overdue mark the old line reads. */
const block = (q: string) => `${q}\n1) Có - em làm ngay\n2) Không - em chờ\nĐề xuất 1: nhanh hơn.`;

async function waiting(text: string): Promise<{ thread: string; id: string }> {
  const thread = await chat.say(chat.bob, text);
  await expect.poll(async () => (await recorded(thread)).length, { timeout: 15_000 }).toBe(1);
  await untilReceived();
  const id = String((await recorded(thread))[0]?.id);
  await db.execute(
    sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - 3 * 3_600_000))} WHERE id = ${id}::uuid`,
  );
  return { thread, id };
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
}, 120_000);

afterAll(() => w.stop());

describe('an ask the master posted outside the waiting message thread', () => {
  it('an open ask whose waiting message is closed is still listed as waiting on its person', async () => {
    const m = await waiting('Ai giữ token Cloudflare vậy ạ?');
    const asked = await post({
      rid: chat.rid,
      text: 'Anh ơi, token Cloudflare ai giữ ạ?',
      asks: m.id,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const said = { rid: chat.rid, thread: m.thread, text: 'Mình đang hỏi người giữ token.' };
    expect((await post({ ...said, answers: [m.id] })).status).toBe(201);
    expect(
      (await owed()).find((o) => o.id === m.id),
      'closed',
    ).toBeUndefined();
    const line = async () => {
      const listed = ((await casesOwedPorts.roomAsksOwed?.(w.projectId)) ?? []).find(
        (a) => a.id === m.id,
      );
      return { listed, text: roomAsksLine(listed ? [listed] : []) };
    };
    const { listed, text } = await line();
    expect(listed?.heard?.asked?.messageId).toBe((asked.body as { messageId: string }).messageId);
    expect(text).toContain('ALREADY ASKED');
    expect(text).toContain('waiting on');
    expect(text).not.toContain('OVERDUE');
    await chat.say(chat.bob, 'Anh Tùng giữ nhé.', m.thread);
    await expect.poll(async () => (await line()).listed, { timeout: 15_000 }).toBeUndefined();
  });

  it('planted: a top-level ask alone leaves the message listed and overdue, every pass', async () => {
    const m = await waiting('Mình cần chốt size áo nào, M hay L?');
    const opened = await post({ rid: chat.rid, text: 'Anh chị chốt giúp size áo M hay L nhé?' });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    for (let pass = 0; pass < 2; pass++) {
      const item = (await owed()).find((o) => o.id === m.id);
      expect(item, 'still owed').toBeDefined();
      expect(item?.asked).toBeUndefined();
    }
  });

  it('green: naming it in asks records it as asked and waiting, not overdue, on every later pass', async () => {
    const m = await waiting('Còn kịp đổi màu không ạ?');
    const asked = await post({
      rid: chat.rid,
      text: block('Anh chị muốn đổi sang màu nào ạ?'),
      asks: m.id,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const messageId = (asked.body as { messageId: string }).messageId;
    for (let pass = 0; pass < 2; pass++) {
      const item = (await owed()).find((o) => o.id === m.id);
      expect(item?.asked?.messageId).toBe(messageId);
      const line = roomAsksLine([
        {
          id: m.id,
          rid: chat.rid,
          thread: m.thread,
          question: 'x',
          sinceMs: item?.sinceMs ?? 0,
          heard: {
            author: 'Bob',
            messageId: m.thread,
            edit: false,
            ...(item?.asked ? { asked: item.asked } : {}),
            // what the owed port gives it: neither flag where asked
          },
        },
      ]);
      expect(line).toContain('ALREADY ASKED');
      expect(line).toContain(messageId);
      expect(line).not.toContain('OVERDUE');
      expect(line).not.toContain('NO STATUS LINE YET');
      expect(line).toContain('do not post the ask again');
    }
  });

  it('the person writing in the thread ends the wait: it is listed as any waiting message', async () => {
    const m = await waiting('Em cần hỏi về phí ship, bao nhiêu vậy?');
    await post({ rid: chat.rid, text: block('Anh chị ở tỉnh nào ạ?'), asks: m.id });
    expect((await owed()).find((o) => o.id === m.id)?.asked).toBeDefined();
    await chat.say(chat.bob, 'Ở Đà Nẵng nhé.', m.thread);
    await expect
      .poll(async () => (await owed()).find((o) => o.id === m.id)?.asked, { timeout: 15_000 })
      .toBeUndefined();
  });

  it('past the no-answer time it reads asked with no answer and is never listed as owed again', async () => {
    const m = await waiting('Bao giờ có hàng, cho mình biết với?');
    await post({ rid: chat.rid, text: block('Anh chị cần hàng ngày nào ạ?'), asks: m.id });
    // the message itself is older than the ask, as it is where a master asks after reading it
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - ASKED_NO_ANSWER_AFTER_MS - 3_600_000))} WHERE id = ${m.id}::uuid`,
    );
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - ASKED_NO_ANSWER_AFTER_MS - 60_000))}
           WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    const item = (await owed()).find((o) => o.id === m.id);
    expect(item?.asked?.noAnswer).toBe(true);
    const line = roomAsksLine([
      {
        id: m.id,
        rid: chat.rid,
        thread: m.thread,
        question: 'x',
        sinceMs: item?.sinceMs ?? 0,
        heard: {
          author: 'Bob',
          messageId: m.thread,
          edit: false,
          ...(item?.asked ? { asked: item.asked } : {}),
        },
      },
    ]);
    expect(line).toContain('no answer');
    expect(line).not.toContain('OVERDUE');
  });

  it('SidCRM replay: the same ask posted again while it is open is refused naming the ask; reworded or after the answer it goes', async () => {
    const m = await waiting('Khách muốn đổi địa chỉ giao, được không ạ?');
    const ask = block('Anh chị gửi giúp địa chỉ mới của khách nhé?');
    const first = await post({ rid: chat.rid, text: ask, asks: m.id });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await post({ rid: chat.rid, text: `${ask}  ` });
    expect(again.status).toBe(409);
    expect(refusalCodes(again.body)).toContain('SUPPORT_POST_REPEATS_OPEN_ASK');
    expect(JSON.stringify(again.body)).toContain('already put to the person');
    const other = await post({ rid: chat.rid, text: 'Một câu khác hẳn: khách ở quận nào ạ?' });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    await chat.say(chat.bob, 'Số 5 Lê Lợi.', m.thread);
    await expect
      .poll(async () => (await post({ rid: chat.rid, text: ask })).status, { timeout: 15_000 })
      .toBe(201);
  });

  it('a post naming none of the owed items answers with the room owed items and a plain note', async () => {
    const m = await waiting('Giá sỉ bao nhiêu vậy?');
    const said = await post({ rid: chat.rid, text: 'Một thông báo chung cho nhóm nhé.' });
    expect(said.status, JSON.stringify(said.body)).toBe(201);
    const body = said.body as { owed: { id: string }[]; note?: string };
    expect(body.owed.map((o) => o.id)).toContain(m.id);
    expect(body.note).toContain(m.id);
    expect(body.note).toContain('asks');
    const named = await post({
      rid: chat.rid,
      text: block('Anh chị cần mức giá cho bao nhiêu cái ạ?'),
      asks: m.id,
    });
    expect((named.body as { note?: string }).note ?? '').not.toContain(m.id);
  });

  it('epod replay: an acknowledgement of a bot notice, posted in its own thread, is no ask waiting on anyone', async () => {
    const m = await waiting(
      'Schedule 2 (monitor) had its first good run at 18:15 21/12 after the earlier failures.',
    );
    const ack = await post({
      rid: chat.rid,
      thread: m.thread,
      text: 'Đã đọc: lịch 2 chạy tốt lại lúc 18:15 21/12. Đây là thông báo giám sát server, không có việc nào cho EPOD nên mình không làm gì thêm.',
      asks: m.id,
    });
    expect(ack.status, JSON.stringify(ack.body)).toBe(201);
    const marks = await rows<{ id: string }>(
      sql`SELECT id FROM support_actions WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    expect(marks, 'asked_waiting rule: a post in the message own thread answers it').toHaveLength(
      0,
    );
    expect((ack.body as { note?: string }).note).toContain('recorded nothing');
    expect((await owed()).find((o) => o.id === m.id)?.asked).toBeUndefined();
  });

  it('an asks naming no waiting message is refused by name and posts nothing', async () => {
    const before = chat.linesIn(chat.rid).length;
    const bad = await post({
      rid: chat.rid,
      text: 'Anh chị chốt giúp nhé?',
      asks: '00000000-0000-4000-8000-000000000000',
    });
    expect(refusalCodes(bad.body)).toContain('SUPPORT_ASKS_UNKNOWN');
    expect(chat.linesIn(chat.rid).length).toBe(before);
  });
});

describe('an ask read against the question block', () => {
  it('an ask that is not the one block stands and comes back with a note naming its rules', async () => {
    const m = await waiting('Khách hỏi giá sỉ');
    const bad = await post({
      rid: chat.rid,
      text: 'Bối cảnh: khách đã hỏi nhiều lần.\nAnh chị chốt giá sỉ nào ạ?',
      asks: m.id,
    });
    expect(bad.status).toBe(201);
    expect(JSON.stringify(bad.body)).not.toContain('SUPPORT_ASK_SHAPE');
    expect(JSON.stringify(bad.body)).toContain('ROOM_ASK_OPTIONS');
    expect(JSON.stringify(bad.body)).toContain('ROOM_REPLY_NO_RECOMMENDATION');
  });

  it('an ask in the one block comes back with no shape note', async () => {
    const m = await waiting('Khách hỏi giá lẻ');
    const good = await post({
      rid: chat.rid,
      text: block('Anh chị chốt giá lẻ nào ạ?'),
      asks: m.id,
    });
    expect(good.status).toBe(201);
    expect(JSON.stringify(good.body)).not.toContain('room-reply shape');
  });
});

// ISS-1985 criterion 8: the raise of an unanswered ask to the owner carries what the record holds: the ask's
// words and who it was put to. Where the record cannot give them, nothing goes to the owner.
describe('an unanswered ask raised to the owner', () => {
  /** The ask is past the no-answer time and the message it answers is older still, as a master reads it first. */
  const aged = async (id: string, message: string) => {
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - ASKED_NO_ANSWER_AFTER_MS - 3_600_000))} WHERE id = ${message}::uuid`,
    );
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - ASKED_NO_ANSWER_AFTER_MS - 60_000))} WHERE id = ${id}::uuid`,
    );
  };
  const digestsOf = (id: string) =>
    rows<{ note: string }>(
      sql`SELECT input->>'note' AS note FROM support_actions WHERE tool = 'unanswered_asks_escalation' AND input->'asks' @> to_jsonb(${id}::text)`,
    );

  it('quotes the ask and names who was asked, read from the record', async () => {
    await w.bindSharedRoom({ settle: false });
    const m = await waiting('Khách hỏi bao giờ có hàng ạ?');
    const ask = block('Anh chị cho em biết khách cần hàng vào ngày nào ạ?');
    expect((await post({ rid: chat.rid, text: ask, asks: m.id })).status).toBe(201);
    const [mark] = await rows<{ id: string }>(
      sql`SELECT id FROM support_actions WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    const [who] = await rows<{ actor_label: string }>(
      sql`SELECT actor_label FROM support_actions WHERE id = ${m.id}::uuid`,
    );
    await aged(String(mark?.id), m.id);
    expect(await escalateUnansweredAsks()).toContain(String(mark?.id));
    const [digest] = await digestsOf(String(mark?.id));
    expect(digest?.note).toContain(
      ask
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/[.!?\s]+$/u, ''),
    );
    expect(who?.actor_label, 'the waiting message names its author').toBeTruthy();
    expect(digest?.note).toContain(`asked of ${who?.actor_label}`);
  });

  it('a waiting message core wrote names no one: the person asked is the member last writing in the thread the ask went in', async () => {
    const m = await waiting('Một ghi chú của hệ thống ạ?');
    await db.execute(
      sql`UPDATE support_actions SET actor_kind = 'core', actor_key = NULL, actor_label = NULL WHERE id = ${m.id}::uuid`,
    );
    const there = await chat.say(chat.bob, 'Mình ở đây nhé.');
    await expect.poll(async () => (await recorded(there)).length, { timeout: 15_000 }).toBe(1);
    const [bob] = await rows<{ actor_label: string }>(
      sql`SELECT actor_label FROM support_actions WHERE external_id = ${there} AND kind = 'message_in'`,
    );
    const ask = 'Anh chị cho em xin giá trị này nhé?';
    expect((await post({ rid: chat.rid, thread: there, text: ask, asks: m.id })).status).toBe(201);
    const [mark] = await rows<{ id: string; to: string | null }>(
      sql`SELECT id, input->>'to' AS to FROM support_actions WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    expect(mark?.to).toBe(bob?.actor_label);
    await aged(String(mark?.id), m.id);
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - ASKED_NO_ANSWER_AFTER_MS - 7_200_000))} WHERE external_id = ${there} AND kind = 'message_in'`,
    );
    expect(await escalateUnansweredAsks()).toContain(String(mark?.id));
    const [digest] = await digestsOf(String(mark?.id));
    expect(digest?.note).toContain(`asked of ${bob?.actor_label}`);
  });

  it('replay: an ask recorded with no person, on a note core wrote and marked raised to none, is listed and then put to the room owner', async () => {
    const m = await waiting('Một ghi chú của hệ thống cho chủ phòng ạ?');
    await db.execute(
      sql`UPDATE support_actions SET actor_kind = 'core', actor_key = NULL, actor_label = NULL WHERE id = ${m.id}::uuid`,
    );
    await db.execute(
      sql`UPDATE integration_bindings SET config = jsonb_set(config, '{masterVoice,grants}', COALESCE(config->'masterVoice'->'grants', '{}'::jsonb) || jsonb_build_object('owner', ${chat.bob.userId}::text), true) WHERE id = (SELECT binding_id FROM support_rooms WHERE rid = ${chat.rid} LIMIT 1)`,
    );
    const ask = 'Anh cho em biết ai giữ token Cloudflare ạ?';
    expect((await post({ rid: chat.rid, text: ask, asks: m.id })).status).toBe(201);
    const [mark] = await rows<{ id: string }>(
      sql`SELECT id FROM support_actions WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    const id = String(mark?.id);
    await db.execute(
      sql`UPDATE support_actions SET input = input - 'to' - 'postedThread' - 'postedRid', output = output || jsonb_build_object('raised', jsonb_build_object('at', now()::text, 'to', 'none')) WHERE id = ${id}::uuid`,
    );
    expect((await post({ rid: chat.rid, thread: m.thread, text: 'Mình đang hỏi.' })).status).toBe(
      201,
    );
    const listed = ((await casesOwedPorts.roomAsksOwed?.(w.projectId)) ?? []).find(
      (a) => a.id === m.id,
    );
    expect(listed?.heard?.author, 'the room owner, read from the record').toBe('bob');
    await aged(id, m.id);
    expect(await escalateUnansweredAsks()).toContain(id);
    const [digest] = await digestsOf(id);
    expect(digest?.note).toContain('asked of bob');
    expect(digest?.note).toContain(ask.toLowerCase().replace(/[.!?\s]+$/u, ''));
    expect(await escalateUnansweredAsks()).not.toContain(id);
  });

  it('posts nothing to the owner where the record names no asked person, and says so on the ask', async () => {
    await db.execute(
      sql`UPDATE integration_bindings SET config = jsonb_set(config, '{masterVoice,grants}', COALESCE(config->'masterVoice'->'grants', '{}'::jsonb) - 'owner', true) WHERE id = (SELECT binding_id FROM support_rooms WHERE rid = ${chat.rid} LIMIT 1)`,
    );
    const m = await waiting('Một câu hỏi khác ạ?');
    await post({ rid: chat.rid, text: block('Anh chị trả lời giúp em câu này nhé?'), asks: m.id });
    const [mark] = await rows<{ id: string }>(
      sql`SELECT id FROM support_actions WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    const id = String(mark?.id);
    // the waiting message the ask names is gone from the record: nobody can be named
    await db.execute(
      sql`UPDATE support_actions SET input = jsonb_set(input, '{of}', to_jsonb(${'00000000-0000-4000-8000-000000000001'}::text)) - 'to' WHERE id = ${id}::uuid`,
    );
    await aged(id, m.id);
    expect(await escalateUnansweredAsks()).not.toContain(id);
    expect(await digestsOf(id)).toHaveLength(0);
    const [after] = await rows<{ raised: { to?: string } | null }>(
      sql`SELECT output->'raised' AS raised FROM support_actions WHERE id = ${id}::uuid`,
    );
    expect(after?.raised?.to).toBe('none');
  });
});

describe('ISS-2111 c18: a thread is told one matter once', () => {
  it('refuses a second telling naming the earlier post, shows the told matter before posting, and takes its edit or another matter', async () => {
    const first = await post({
      rid: chat.rid,
      text: block('Proxy bản 1: anh duyệt cho em chạy proxy mới không ạ?'),
      matter: 'Proxy approval',
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const told = String((first.body as { messageId: string }).messageId);
    const checked = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/master-draft-checks`,
      { rid: chat.rid, thread: told, draft: 'Proxy bản 2: anh duyệt lại giúp em nhé?' },
    );
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(String((checked.body as { note: string }).note)).toContain(
      `"proxy approval" (post ${told}`,
    );
    for (const again of [
      { rid: chat.rid, thread: told, text: 'Proxy bản 2: anh duyệt lại giúp em nhé?' },
      { rid: chat.rid, text: 'Proxy bản 2, luồng mới: anh duyệt giúp em?' },
    ]) {
      const out = await post({ ...again, matter: '  proxy   APPROVAL ' });
      expect(out.status, JSON.stringify(out.body)).toBe(409);
      expect(refusalCodes(out.body)).toContain('SUPPORT_POST_MATTER_TOLD');
      expect(JSON.stringify(out.body)).toContain(`master-posts/${told}`);
    }
    const edited = await api(
      w.owner,
      'PATCH',
      `/api/projects/${w.projectId}/support/master-posts/${told}`,
      { text: block('Proxy bản 2: anh duyệt cho em chạy proxy mới không ạ?') },
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const other = await post({
      rid: chat.rid,
      thread: told,
      text: 'Proxy đã chạy xong bản 2 ạ.',
      matter: 'proxy rollout',
    });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
  });
});

// ISS-2111 c18 (newest verdict): the card never named `matter`, so a re-ask posted again; the worked call
// the master-posts card shows is the call tested here, sent twice as an agent copies it
describe('ISS-2111 c18: the master-posts card’s worked call names its matter', () => {
  it('posts the card’s example once and refuses its repeat naming the first post', async () => {
    const card = SUPPORT_REST_CARDS['POST /api/projects/:id/support/master-posts'];
    const example = { ...card.example, rid: chat.rid };
    expect(example.matter).toBeTruthy();
    const first = await post(example);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const told = String((first.body as { messageId: string }).messageId);
    const again = await post(example);
    expect(again.status, JSON.stringify(again.body)).toBe(409);
    expect(refusalCodes(again.body)).toContain('SUPPORT_POST_MATTER_TOLD');
    expect(JSON.stringify(again.body)).toContain(`master-posts/${told}`);
    expect(JSON.stringify(card)).toContain('SUPPORT_POST_MATTER_TOLD');
  });
});

// FB-1531: sid-sso's master opened a case waiting on room_agent in a converted room, where no room agent
// runs; it sat waiting a day, owed by nobody
describe('FB-1531: a case waits on no room agent where the master voices every room', () => {
  it('refuses the room_agent wait, at the opening and in a later say, naming the seats that can take it', async () => {
    const open = (waitOn?: { role: string }) =>
      api(w.owner, 'POST', `/api/projects/${w.projectId}/cases`, {
        title: 'Access for ISS-35',
        as: 'master',
        message: 'Who grants the SSO access?',
        seats: [{ role: 'room_agent' }],
        ...(waitOn ? { waitOn } : {}),
      });
    const refused = await open({ role: 'room_agent' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect((refused.body as { code: string }).code).toBe('CASE_WAIT_TARGET_INVALID');
    expect(JSON.stringify(refused.body)).toContain('owed by nobody');
    expect(JSON.stringify(refused.body)).toContain(chat.rid);
    const opened = await open();
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const id = String((opened.body as { id: string }).id);
    const handed = await api(w.owner, 'POST', `/api/cases/${id}/messages`, {
      as: 'master',
      body: 'The room agent should ask.',
      waitOn: { role: 'room_agent' },
    });
    expect((handed.body as { code: string }).code).toBe('CASE_WAIT_TARGET_INVALID');
  });
});

// ISS-2287 c16 (ISS-2078 c1): a master post of `x x x` passed the length floor and reached the room
describe('ISS-2078: a master post with no content', () => {
  it('is refused SUPPORT_POST_NO_CONTENT and writes nothing to the room; a short real answer posts', async () => {
    const before = chat.linesIn(chat.rid).length;
    for (const text of ['x x x', '. . .']) {
      const out = await post({ rid: chat.rid, text });
      expect(out.status, JSON.stringify(out.body)).toBe(400);
      expect(refusalCodes(out.body)).toContain('SUPPORT_POST_NO_CONTENT');
    }
    expect(chat.linesIn(chat.rid)).toHaveLength(before);
    const real = await post({ rid: chat.rid, text: 'Đã xong ạ.' });
    expect(real.status, JSON.stringify(real.body)).toBe(201);
  });
});
