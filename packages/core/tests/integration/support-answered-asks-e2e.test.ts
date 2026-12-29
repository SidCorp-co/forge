import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { unaskedPersonWaitsOf } from '../../src/issues/unasked-person-wait.js';
import { personQuestionsLine } from '../../src/masters/owed-stale.js';
import { questionsOwedToPerson } from '../../src/questions/owed-to-person.js';
import {
  ASKED_NO_ANSWER_AFTER_MS,
  askedOf,
  escalateUnansweredAsks,
} from '../../src/support/master-voice-asked.js';
import { openAsksOutsideOwed } from '../../src/support/master-voice-asked-open.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { api } from '../helpers/api.js';
import { createTestIssue, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-asked.ts
// @direct-test-of packages/core/src/support/master-post-asks.ts
// @direct-test-of packages/core/src/support/master-voice-asked-open.ts
// @direct-test-of packages/core/src/support/master-draft-check.ts
// @direct-test-of packages/core/src/support/master-draft-answered.ts
// @direct-test-of packages/core/src/support/room-decision-search.ts
// @direct-test-of packages/core/src/support/room-decision-route.ts
// @direct-test-of packages/core/src/questions/open-facts.ts
// @direct-test-of packages/core/src/issues/unasked-person-wait.ts
//
// ISS-2129: a post that asks nothing is no ask owed; an ask a person settled elsewhere is cleared; the owner is
// told a real question; a master's draft check reads the thread for an answer already given (epod, 2026-12-23,

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const project = (path: string) => `/api/projects/${w.projectId}/support/${path}`;
const post = (body: unknown) => api(w.owner, 'POST', project('master-posts'), body);
const check = (body: unknown) => api(w.owner, 'POST', project('master-draft-checks'), body);
const recorded = (ext: string) =>
  rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE external_id = ${ext} AND kind = 'message_in'`,
  );
const marks = (of: string) =>
  rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE tool = 'asked_waiting' AND input->>'of' = ${of}`,
  );
const owed = async () => {
  const all = await roomMessagesOwed(w.projectId);
  const asked = await askedOf(all);
  return all.map((m) => ({ ...m, asked: asked.get(m.id) }));
};
const ago = (ms: number) => sqlTimestamp(new Date(Date.now() - ms));

async function waiting(text: string): Promise<{ thread: string; id: string }> {
  const thread = await chat.say(chat.bob, text);
  await expect.poll(async () => (await recorded(thread)).length, { timeout: 15_000 }).toBe(1);
  await untilReceived();
  const id = String((await recorded(thread))[0]?.id);
  await db.execute(
    sql`UPDATE support_actions SET created_at = ${ago(3 * 3_600_000)} WHERE id = ${id}::uuid`,
  );
  return { thread, id };
}

async function aged(mark: string, message: string, ms = 41 * 3_600_000) {
  await db.execute(
    sql`UPDATE support_actions SET created_at = ${ago(ms + 3_600_000)} WHERE id = ${message}::uuid`,
  );
  await db.execute(
    sql`UPDATE support_actions SET created_at = ${ago(ms)} WHERE id = ${mark}::uuid`,
  );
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

describe('criterion 1 and 3: a post that asks nothing is no ask owed', () => {
  it('a status note naming `asks` records no ask, raises nothing to the owner, and its answer says so', async () => {
    const m = await waiting('Bản mới lên chưa ạ?');
    const note = 'Bản 1.143.0 đã lên, phần xóa ảnh sạch trên cdn.';
    const posted = await post({ rid: chat.rid, text: note, asks: m.id });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    expect(JSON.stringify(posted.body)).toContain('asks` recorded nothing');
    expect(await marks(m.id), 'no ask record for a statement').toHaveLength(0);
    expect((await owed()).find((o) => o.id === m.id)?.asked, 'not listed as asked').toBeUndefined();
    expect(
      await escalateUnansweredAsks(new Date(Date.now() + 2 * ASKED_NO_ANSWER_AFTER_MS)),
    ).not.toContain(m.id);
  });

  it('green: a real question is recorded and raised, naming the question and who it was put to', async () => {
    await w.bindSharedRoom({ settle: false });
    const m = await waiting('Khách cần hàng khi nào ạ?');
    const ask = 'Anh chị cho em biết khách cần hàng vào ngày nào ạ?';
    expect((await post({ rid: chat.rid, text: ask, asks: m.id })).status).toBe(201);
    const [mark] = await marks(m.id);
    await aged(String(mark?.id), m.id, ASKED_NO_ANSWER_AFTER_MS + 60_000);
    expect(await escalateUnansweredAsks()).toContain(String(mark?.id));
    const [digest] = await rows<{ note: string }>(
      sql`SELECT input->>'note' AS note FROM support_actions WHERE tool = 'unanswered_asks_escalation' AND input->'asks' @> to_jsonb(${String(mark?.id)}::text)`,
    );
    expect(digest?.note).toContain('khách cần hàng vào ngày nào');
    expect(digest?.note).toContain('asked of bob');
  });
});

describe('ISS-2288 c30: an ask whose own record is answered is cleared', () => {
  // placed before criterion 2: a room decision recorded there would clear every older ask of this room
  async function askOnQuestion(status: 'open' | 'answered', tag: string, askedAgo: number) {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} ORDER BY (project_id = ${w.projectId}::uuid) DESC LIMIT 1`,
    );
    if (!room) throw new Error(`no room record for ${chat.rid}`);
    const steps = [
      {
        round: 1,
        prompt: 'which way?',
        askedAt: new Date().toISOString(),
        answerShape: 'free_text',
        needed: 'x',
      },
    ];
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps, about)
          VALUES (gen_random_uuid(), ${w.projectId}::uuid, ${status}, 'human', ${JSON.stringify(steps)}::jsonb, '{}'::jsonb)
          RETURNING id`,
    );
    const thread = `question-${tag}`;
    const [note] = await rows<{ id: string }>(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, output, external_id, created_at)
          VALUES (${room.id}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'core',
                  ${JSON.stringify({ note: `hand-off ${tag}`, forgeQuestion: q?.id, round: 1 })}::jsonb,
                  ${JSON.stringify({ voiced: { projects: [w.projectId] } })}::jsonb,
                  ${`note:${tag}`}, ${ago(askedAgo + 3_600_000)})
          RETURNING id`,
    );
    const [mark] = await rows<{ id: string }>(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, created_at)
          VALUES (${room.id}::uuid, ${w.projectId}::uuid, ${thread}, 'routed', 'core', 'asked_waiting',
                  ${JSON.stringify({ of: note?.id, text: `which way for ${tag}?`, to: 'bob' })}::jsonb,
                  '{"messageId":null}'::jsonb, ${ago(askedAgo)})
          RETURNING id`,
    );
    return { of: String(note?.id), mark: String(mark?.id) };
  }

  it('an ask 41 h old whose question record is answered raises no line; one still open does', async () => {
    await waiting('Có ai xem giúp câu hỏi này không ạ?');
    const open = await askOnQuestion('open', 'c30-open', 0);
    const done = await askOnQuestion('answered', 'c30-answered', 41 * 3_600_000);
    const listed = (await openAsksOutsideOwed(w.projectId, [])).map((a) => a.id);
    expect(listed, 'the open question is still asked and waiting').toContain(open.of);
    // red before: only a member's later message or a room decision ended an ask; the answered record did not
    expect(listed, 'its question record is answered').not.toContain(done.of);
    expect(await escalateUnansweredAsks()).not.toContain(done.mark);
  });
});

describe('criterion 2: a question answered elsewhere on the record is cleared', () => {
  it('an ask 41 h old whose answer was recorded as a decision from a message of its room raises no line', async () => {
    const m = await waiting('Ai tạo tài khoản cho khách ạ?');
    expect(
      (await post({ rid: chat.rid, text: 'Anh ơi, ai tạo tài khoản cho khách ạ?', asks: m.id }))
        .status,
    ).toBe(201);
    const [mark] = await marks(m.id);
    await aged(String(mark?.id), m.id);
    expect((await owed()).find((o) => o.id === m.id)?.asked?.noAnswer).toBe(true);
    const issue = await createTestIssue(w.projectId, w.ownerId, 2129, {
      status: 'open',
      createdAt: new Date(),
    });
    const made = await api(w.owner, 'POST', project('room-decisions'), {
      attachTo: issue.key,
      key: 'account.owner',
      value: 'Mai creates the account',
      by: 'bob',
      message: `${chat.rid}/answer1`,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(
      (await owed()).find((o) => o.id === m.id)?.asked,
      'answered on the record',
    ).toBeUndefined();
    expect(await escalateUnansweredAsks()).not.toContain(String(mark?.id));
  });
});

describe('criterion 4: the master draft check reads the thread it posts into', () => {
  it('epod 2026-12-23: the owner answered after the ask; a re-ask draft is reported with the answer message id and still posts', async () => {
    const root = await chat.say(chat.bob, 'Chị Mai có tạo được tài khoản chưa ạ?');
    await expect.poll(async () => (await recorded(root)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    const ask = 'Anh chị cho em biết ai tạo tài khoản cho khách ạ?';
    expect((await post({ rid: chat.rid, thread: root, text: ask })).status).toBe(201);
    const answer = await chat.say(chat.bob, 'Mai tạo cho', root);
    await expect.poll(async () => (await recorded(answer)).length, { timeout: 15_000 }).toBe(1);

    const re = await check({ rid: chat.rid, thread: root, draft: ask });
    expect(re.status, 'a finding, never a refusal').toBe(200);
    const body = re.body as { answered?: { messageId: string; text: string }[]; note: string };
    expect(body.answered?.map((a) => a.messageId)).toEqual([answer]);
    expect(body.answered?.[0]?.text).toBe('Mai tạo cho');
    expect(body.note).toContain(answer);
    expect(body.note).toContain('room-decisions');

    const plain = await check({ rid: chat.rid, thread: root, draft: 'Em đã tạo xong tài khoản.' });
    expect(
      (plain.body as { answered?: unknown }).answered,
      'a statement re-asks nothing',
    ).toBeUndefined();
  });
});

describe('criterion 4 (reopened): the whole wait window, of the person the draft addresses', () => {
  it('an answer older than three later messages of another member is still reported with its id', async () => {
    const root = await chat.say(chat.bob, 'Chị Mai có tạo được tài khoản chưa ạ?');
    await expect.poll(async () => (await recorded(root)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    const ask = '@bob anh chị cho em biết ai tạo tài khoản cho khách ạ?';
    expect((await post({ rid: chat.rid, thread: root, text: ask })).status).toBe(201);
    const answer = await chat.say(chat.bob, 'Mai tạo cho', root);
    const later: string[] = [];
    for (const t of ['đang xem', 'đã ghi nhận', 'chờ thêm']) {
      later.push(await chat.say(chat.alice, t, root));
    }
    for (const id of [answer, ...later]) {
      await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    }
    const re = await check({ rid: chat.rid, thread: root, draft: ask });
    expect(re.status).toBe(200);
    const body = re.body as { answered?: { messageId: string; by: string | null }[]; note: string };
    expect(body.answered?.map((a) => a.messageId)).toEqual([answer]);
    expect(body.note).toContain(answer);
  });

  it('a question put to a person by name is recorded as asked of that person, not the waiting message author', async () => {
    const m = await waiting('Khách cần gì thêm ạ?');
    const posted = await post({
      rid: chat.rid,
      text: '@alice chị cho em biết khách cần gì thêm ạ?',
      asks: m.id,
    });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const [mark] = await rows<{ to: string | null }>(
      sql`SELECT input->>'to' AS "to" FROM support_actions WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    expect(mark?.to).toBe('alice');
  });
});

describe('criterion 5: a decision is found by subject across the project', () => {
  it('gwork ISS-237: the ruling is found from the sibling issue question and cited with its issue', async () => {
    const ruled = await createTestIssue(w.projectId, w.ownerId, 237, {
      status: 'open',
      createdAt: new Date(),
    });
    await createTestIssue(w.projectId, w.ownerId, 238, { status: 'open', createdAt: new Date() });
    const made = await api(w.owner, 'POST', project('room-decisions'), {
      attachTo: ruled.key,
      key: 'held-number.reason',
      value: 'a reason is required when adding a customer to a held number',
      by: 'chuongld',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const found = await api(
      w.owner,
      'GET',
      `${project('room-decisions')}?about=${encodeURIComponent('Is a reason required when adding a customer to a held number?')}`,
    );
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    const hits = (found.body as { decisions: { item: string; key: string }[] }).decisions;
    expect(hits.map((h) => [h.item, h.key])).toEqual([[ruled.key, 'held-number.reason']]);
    const unrelated = await api(
      w.owner,
      'GET',
      `${project('room-decisions')}?about=${encodeURIComponent('which colour is the banner')}`,
    );
    expect((unrelated.body as { decisions: unknown[] }).decisions).toEqual([]);

    const draft = await check({
      rid: chat.rid,
      draft:
        'Is a reason required when adding a customer to a held number?\n1) yes\n2) no\nI recommend 1: audit.',
    });
    expect((draft.body as { decided?: { item: string }[] }).decided?.[0]?.item).toBe(ruled.key);
  });
});

describe('ISS-2282 c35: a post naming an open question in `asks` records the ask on it', () => {
  const openQuestion = async (projectId: string, prompt: string) => {
    const steps = [
      {
        round: 1,
        prompt,
        askedAt: new Date().toISOString(),
        answerShape: 'free_text',
        needed: 'x',
      },
    ];
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps, about)
          VALUES (gen_random_uuid(), ${projectId}::uuid, 'open', 'human', ${JSON.stringify(steps)}::jsonb, '{}'::jsonb)
          RETURNING id`,
    );
    return String(q?.id);
  };
  const lineOf = async (id: string) => {
    const line = personQuestionsLine(await questionsOwedToPerson(w.projectId));
    const at = line.indexOf(`${id} (`);
    return { line, entry: line.slice(at, line.indexOf(')', line.indexOf(')', at) + 1) + 1) };
  };

  it('holds when, where and by which message it was asked; the brief says asked, then that a reply came', async () => {
    const q = await openQuestion(w.projectId, 'Ship the proxy 0.5.0 to production?');
    const before = await lineOf(q);
    expect(before.line).toContain('no post has put');
    const posted = await post({
      rid: chat.rid,
      text: 'Anh ơi, cho em đưa bản proxy 0.5.0 lên production nhé?',
      asks: q,
    });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const { messageId, thread } = posted.body as { messageId: string; thread: string };
    const [read1, read2] = [await lineOf(q), await lineOf(q)];
    expect(read1.line).toContain(
      `in thread ${thread} of room ${chat.rid} by message ${messageId}, no answer yet`,
    );
    expect(read1.line).toContain('already put to its person');
    expect(read2.line, 'a second read lists it asked, not to ask').toBe(read1.line);
    const [still] = await rows<{ status: string }>(
      sql`SELECT status FROM agent_questions WHERE id = ${q}::uuid`,
    );
    expect(still).toMatchObject({ status: 'open' });
    await chat.say(chat.bob, 'Ok em, cứ lên đi.', thread);
    await untilReceived();
    await expect
      .poll(async () => (await lineOf(q)).line, { timeout: 15_000 })
      .toContain('a reply in that thread since: read it');
  });

  it('a question of another project is refused by name, and nothing is posted', async () => {
    const other = await createTestProject(w.ownerId);
    const theirs = await openQuestion(other.id, 'Their question?');
    const refused = await post({ rid: chat.rid, text: 'Anh ơi, câu này sao ạ?', asks: theirs });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(JSON.stringify(refused.body)).toContain('SUPPORT_ASKS_OTHER_PROJECT');
    const [mark] = await rows(
      sql`SELECT 1 FROM support_actions WHERE tool = 'question_asked' AND input->>'of' = ${theirs}`,
    );
    expect(mark).toBeUndefined();
  });
});

describe('ISS-2282 c49: an earlier post that put an open question without naming it is recorded as its ask', () => {
  const openQuestion = async (projectId: string, prompt: string) => {
    const steps = [
      { round: 1, prompt, askedAt: new Date().toISOString(), answerShape: 'free_text', needed: 'x' },
    ];
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps, about)
          VALUES (gen_random_uuid(), ${projectId}::uuid, 'open', 'human', ${JSON.stringify(steps)}::jsonb, '{}'::jsonb)
          RETURNING id`,
    );
    return String(q?.id);
  };
  const line = async () => personQuestionsLine(await questionsOwedToPerson(w.projectId));
  const askedBy = (messageId: string, body: unknown) =>
    api(w.owner, 'POST', project(`master-posts/${messageId}/asks`), body);
  const questionMarks = (of: string) =>
    rows<{ id: string }>(
      sql`SELECT id FROM support_actions WHERE tool = 'question_asked' AND input->>'of' = ${of}`,
    );

  // sid-sso ISS-35 (FB-1723): the owner asked by post 329oq8zDna3BdwZm6 on 2026-12-26, question f8003212 filed
  // on 2026-12-27, and the brief went on saying no post had put it
  it('red before: listed never asked; after the door, listed once as asked at the post’s time, thread and message', async () => {
    const posted = await post({
      rid: chat.rid,
      text: 'Anh ơi, cho em bật đăng nhập SSO cho khách hàng mới nhé?',
    });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const { messageId, thread } = posted.body as { messageId: string; thread: string };
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${ago(30 * 3_600_000)} WHERE tool = 'master_post' AND external_id = ${messageId}`,
    );
    const [{ at } = { at: '' }] = await rows<{ at: Date }>(
      sql`SELECT created_at AS at FROM support_actions WHERE tool = 'master_post' AND external_id = ${messageId}`,
    );
    const q = await openQuestion(w.projectId, 'Turn SSO sign-in on for new customers?');

    const before = await line();
    const cut = before.indexOf('already put to');
    const toAsk = cut < 0 ? before : before.slice(0, cut);
    expect(toAsk, 'red: the brief lists it as no post has put it').toContain(`${q} (`);
    expect(toAsk).toContain('no post has put');

    const recorded = await askedBy(messageId, { asks: q });
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
    expect(recorded.body).toMatchObject({ question: q, messageId, thread, rid: chat.rid });
    const after = await line();
    expect(after.split(q).length - 1, 'listed once').toBe(1);
    expect(after.indexOf(q)).toBeGreaterThan(after.indexOf('already put to'));
    expect(after).toContain(
      `${q} (0 h open, asked ${new Date(at).toISOString()} in thread ${thread} of room ${chat.rid} by message ${messageId}, no answer yet)`,
    );

    const again = await askedBy(messageId, { asks: q });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ already: true });
    expect(await questionMarks(q)).toHaveLength(1);
  });

  it('refuses by name a message that is no master post, another project’s post, and another project’s question', async () => {
    const q = await openQuestion(w.projectId, 'Which proxy goes live?');
    const member = await chat.say(chat.bob, 'Em hỏi chút về proxy ạ?');
    await expect.poll(async () => (await recorded(member)).length, { timeout: 15_000 }).toBe(1);
    const notPost = await askedBy(member, { asks: q });
    expect(notPost.status, JSON.stringify(notPost.body)).toBe(404);
    expect(JSON.stringify(notPost.body)).toContain('SUPPORT_POST_UNKNOWN');

    const other = await createTestProject(w.ownerId);
    const posted = await post({ rid: chat.rid, text: 'Anh chọn proxy nào lên trước ạ?' });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const { messageId } = posted.body as { messageId: string };
    const theirs = await openQuestion(other.id, 'Their question?');
    const otherQuestion = await askedBy(messageId, { asks: theirs });
    expect(otherQuestion.status, JSON.stringify(otherQuestion.body)).toBe(403);
    expect(JSON.stringify(otherQuestion.body)).toContain('SUPPORT_ASKS_OTHER_PROJECT');

    await db.execute(
      sql`UPDATE support_actions SET input = input || ${JSON.stringify({ for: other.id })}::jsonb WHERE tool = 'master_post' AND external_id = ${messageId}`,
    );
    const otherPost = await askedBy(messageId, { asks: q });
    expect(otherPost.status, JSON.stringify(otherPost.body)).toBe(403);
    expect(JSON.stringify(otherPost.body)).toContain('SUPPORT_POST_NOT_YOURS');
    expect(await questionMarks(q)).toHaveLength(0);
    expect(await questionMarks(theirs)).toHaveLength(0);
  });
});

describe('ISS-2282 c34: a hold whose decision names the chat ask is not listed as unasked', () => {
  const later = () => new Date(Date.now() + 13 * 3_600_000);
  const listed = async (issueId: string) =>
    (await unaskedPersonWaitsOf(w.projectId, later())).filter((u) => u.issueId === issueId);
  const decide = (issueId: string, decision: string, why: string) =>
    api(w.owner, 'POST', `/api/issues/${issueId}/events`, {
      kind: 'decision',
      contract: 1,
      fields: [
        { key: 'decision', value: decision },
        { key: 'why', value: why },
      ],
    });

  it('is quiet at 12 hours once a decision cites the ask, a master post or a DM another seat sent (c127)', async () => {
    const held = await createTestIssue(w.projectId, w.ownerId, 226, {
      status: 'in_progress',
      createdAt: new Date(Date.now() - 30 * 3_600_000),
    });
    const hold = await decide(held.id, 'hold', 'held for the owner to approve the deploy');
    expect(hold.status, JSON.stringify(hold.body)).toBe(201);
    expect(await listed(held.id)).toMatchObject([{ stage: 'owner', who: 'the owner', hours: 43 }]);
    const posted = await post({
      rid: chat.rid,
      text: 'Anh duyệt deploy bản sửa đăng nhập giúp em nhé?',
    });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    await rows(
      sql`UPDATE support_actions SET external_id = 'Hq3kd8Zr2mPwYx7aB' WHERE tool = 'master_post' AND external_id = ${(posted.body as { messageId: string }).messageId}`,
    );
    const recorded = await decide(
      held.id,
      'hold until the owner approves the deploy',
      'the owner was asked in chat by message Hq3kd8Zr2mPwYx7aB; no answer yet',
    );
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
    expect(await listed(held.id)).toEqual([]);

    const dm = await createTestIssue(w.projectId, w.ownerId, 227, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    expect(
      (
        await decide(
          dm.id,
          'hold until the owner approves the deploy',
          'asked in chat by message MQvQGpzDHPsfKy6RL (roto, DM room 6b1e0fde334c5b59ceb7a94d); no answer yet',
        )
      ).status,
    ).toBe(201);
    expect(await listed(dm.id)).toEqual([]);
  });
});
