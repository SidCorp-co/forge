import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { personQuestionsLine } from '../../src/masters/owed-stale.js';
import { questionsOwedToPerson } from '../../src/questions/owed-to-person.js';
import { api } from '../helpers/api.js';
import { createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-post-asks.ts
// @direct-test-of packages/core/src/support/master-voice-asked.ts
// @direct-test-of packages/core/src/questions/asked-reply.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const project = (path: string) => `/api/projects/${w.projectId}/support/${path}`;
const post = (body: unknown) => api(w.owner, 'POST', project('master-posts'), body);
const recorded = (ext: string) =>
  rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE external_id = ${ext} AND kind = 'message_in'`,
  );
const ago = (ms: number) => sqlTimestamp(new Date(Date.now() - ms));

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
}, 120_000);

afterAll(() => w.stop());

const openQuestion = async (projectId: string, prompt: string, id?: string) => {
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
        VALUES (COALESCE(${id ?? null}::uuid, gen_random_uuid()), ${projectId}::uuid, 'open', 'human', ${JSON.stringify(steps)}::jsonb, NULL)
        RETURNING id`,
  );
  return String(q?.id);
};
const line = async () => personQuestionsLine(await questionsOwedToPerson(w.projectId));
const askedBy = (messageId: string, body: unknown) =>
  api(w.owner, 'POST', project(`master-posts/${messageId}/asks`), body);

describe('ISS-2282 c49: an earlier post that put an open question without naming it is recorded as its ask', () => {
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

  // ISS-2288 c138 (FB-1752): another member's posts are no reply; the asked person's is, named past 20 posts
  it('reads as replied only once the asked person writes after the ask, and names that message, however many posts followed', async () => {
    const posted = await post({ rid: chat.rid, text: '@bob anh duyệt proxy mới giúp em nhé?' });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const { messageId, thread } = posted.body as { messageId: string; thread: string };
    const q = await openQuestion(w.projectId, 'Bob approves the new proxy?');
    expect((await askedBy(messageId, { asks: q })).status).toBe(201);
    const [{ room = '' } = {}] = await rows<{ room: string }>(
      sql`SELECT room_id AS room FROM support_actions WHERE tool = 'master_post' AND external_id = ${messageId}`,
    );
    let n = 0;
    const lines = async (who: { userId: string; username: string }, count: number) => {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        n += 1;
        const ext = `askReply${String(n).padStart(9, '0')}`;
        ids.push(ext);
        await db.execute(sql`
          INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id, created_at)
          VALUES (${room}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'member', ${who.userId}, ${who.username},
                  ${JSON.stringify({ text: `${who.username} ${n}` })}::jsonb, ${ext}, now() + ${`${n} seconds`}::interval)`);
      }
      return ids;
    };
    await lines(chat.alice, 21);
    const before = await line();
    expect(before).toContain(`by message ${messageId}, no answer yet)`);

    const [bobs] = await lines(chat.bob, 1);
    await db.execute(
      sql`UPDATE support_actions SET input = jsonb_build_object('text', 'Duyệt proxy mới nhé') WHERE external_id = ${bobs}`,
    );
    await lines(chat.alice, 21);
    const after = await line();
    expect(after).toContain(`answered there by bob in message ${bobs}`);
    expect(after).toContain(`threads/${thread}?rid=${chat.rid}&message=${bobs}`);
    const read = await api(
      w.owner,
      'GET',
      `${project(`master-posts/threads/${thread}`)}?rid=${chat.rid}&message=${bobs}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect((read.body.posts as { message: string }[])[0]?.message).toBe(bobs);
    expect(String(read.body.earlier)).toContain('older posts were left out');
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

describe('ISS-2395 c13, c14: a reply is offered as the answer only where it answers that question', () => {
  const asked = async (text: string, prompt: string, id: string) => {
    const posted = await post({ rid: chat.rid, text });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const { messageId, thread } = posted.body as { messageId: string; thread: string };
    const q = await openQuestion(w.projectId, prompt, id);
    expect((await askedBy(messageId, { asks: q })).status).toBe(201);
    const [{ room = '', conversation = '' } = {}] = await rows<{
      room: string;
      conversation: string;
    }>(
      sql`SELECT room_id AS room, conversation_id AS conversation FROM support_actions WHERE tool = 'master_post' AND external_id = ${messageId}`,
    );
    return { q, messageId, thread, room, conversation };
  };
  const said = async (
    at: { room: string; thread: string },
    who: { key: string; label: string } | 'master',
    ext: string,
    text: string,
    seconds: number,
    extra: Record<string, unknown> = {},
  ) => {
    const member = who !== 'master';
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, tool, input, external_id, created_at)
      VALUES (${at.room}::uuid, ${w.projectId}::uuid, ${at.thread}, ${member ? 'message_in' : 'announced'},
              ${member ? 'member' : 'session'}, ${member ? who.key : null}, ${member ? who.label : null},
              ${member ? null : 'master_post'}, ${JSON.stringify({ text, ...extra })}::jsonb, ${ext},
              now() + ${`${seconds} seconds`}::interval)`);
  };
  const facts = async (q: string) => {
    const listed = await api(w.owner, 'GET', `/api/questions?projectId=${w.projectId}&status=open`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const one = (listed.body.questions as { id: string; facts: unknown }[]).find((x) => x.id === q);
    return one?.facts as { asked: { replied: boolean; reply?: { message: string } } | null };
  };
  const roto = { key: 'u-roto', label: 'roto' };
  const chuongld = { key: 'u-chuongld', label: 'chuongld' };

  // sid-sso ISS-35 (FB-1870): f8003212 kept open against chuongld's "Ok", which answered another ask; the brief re-offered it
  it('c13: a reply the question was kept open against is no longer offered as its answer, and the brief says so', async () => {
    const a = await asked(
      '@chuongld anh chốt giúp em: client FlexCore có chuyển sang đăng nhập SSO không ạ?',
      'Does the FlexCore client move to SSO sign-in?',
      'f8003212-0000-4000-8000-000000000035',
    );
    await said(a, chuongld, '6x4yTyaklNXK9NlGU', 'Ok', 5);
    expect(
      await line(),
      'a bare Ok quoting nothing answers no named subject (ISS-2432 c8)',
    ).not.toContain('answered there by chuongld in message 6x4yTyaklNXK9NlGU');

    const kept = {
      reason:
        'chuongld\'s message 6x4yTyaklNXK9NlGU ("Ok") answered the 0.30.0 release ask posted just before it, not the FlexCore client ask',
      at: new Date().toISOString(),
      by: w.ownerId,
    };
    await db.execute(
      sql`UPDATE agent_questions SET steps = jsonb_set(steps, '{0,kept}', ${JSON.stringify(kept)}::jsonb) WHERE id = ${a.q}::uuid`,
    );
    const after = await line();
    expect(after, 'red: the reply kept against it is offered as its answer again').not.toContain(
      'answered there by chuongld in message 6x4yTyaklNXK9NlGU',
    );
    expect(after).toContain(
      `by message ${a.messageId}, kept open against message 6x4yTyaklNXK9NlGU, read and found no answer to it`,
    );
    expect((await facts(a.q)).asked?.reply).toBeUndefined();

    await said(a, chuongld, 'flexCoreSsoYes035', 'FlexCore chuyển sang SSO nhé', 9, {
      replyTo: a.messageId,
    });
    expect(await line()).toContain('answered there by chuongld in message flexCoreSsoYes035');
  });

  // sidpeak ISS-226 (FB-1873): roto's message in ba9b76ac's thread answered the Mailpit post (ISS-223), offered as its answer
  it('c14: a later message answering another post in the same thread is no answer; one quoting the ask is', async () => {
    const a = await asked(
      '@roto anh chốt giúp em: mỗi tài khoản có mật khẩu tạm riêng không ạ? (ISS-226)',
      'Does each account get its own temporary password?',
      'ba9b76ac-0000-4000-8000-000000000226',
    );
    await said(
      a,
      'master',
      'mailpitStaging223',
      '@roto Mailpit trên staging đã nhận mail chưa anh? (ISS-223)',
      3,
    );
    await said(a, roto, 'yNj2Z3zw65T5LZebm', 'Mailpit staging nhận mail rồi nhé', 6);
    const before = await line();
    expect(before, 'red: a message about Mailpit is offered as the password answer').not.toContain(
      'answered there by roto in message yNj2Z3zw65T5LZebm',
    );
    expect(before).toContain(
      `by message ${a.messageId}, no reply tied to it yet: no later message in that thread quotes it`,
    );
    const listed = await facts(a.q);
    expect(listed.asked?.reply).toBeUndefined();
    expect(listed.asked?.replied).toBe(true);

    await said(a, roto, 'pwdQuotedReply226', 'Có, mỗi tài khoản một mật khẩu tạm', 9, {
      replyTo: a.messageId,
    });
    expect(await line()).toContain('answered there by roto in message pwdQuotedReply226');
    expect((await facts(a.q)).asked?.reply?.message).toBe('pwdQuotedReply226');
  });

  // sidpeak ISS-226 (FB-1896): a Mailpit reply for ISS-223 right after the ask was named its answer
  it('c15: a message right after the ask about another issue is no answer; one on the ask’s subject is', async () => {
    const a = await asked(
      '@roto mật khẩu tạm có gửi qua email cho từng tài khoản không ạ? (ISS-226)',
      'Is the temporary password mailed to each account holder?',
      'ba9b76ac-0000-4000-8000-000000000228',
    );
    await said(a, roto, 'mailpitOk223', 'Ok anh đồng ý dùng Mailpit trên staging cho ISS-223', 4);
    await said(a, roto, 'mailpitOk224', 'Dùng Mailpit trên staging luôn, khỏi gửi mail thật', 5);
    await said(a, roto, 'mailpitShort', 'Mailpit staging nhận mail rồi nhé', 5);
    await said(a, roto, 'meetingShort', 'Chiều nay anh họp nhé', 5);
    await said(a, roto, 'lowerKey223', 'iss-223 dùng Mailpit nhé', 5);
    await said(
      a,
      roto,
      'adsEmail',
      'Bên marketing đang chạy quảng cáo email tuần này, em xem giúp anh',
      6,
    );
    await said(a, roto, 'okOther', 'Ok em', 6, { replyTo: 'someOtherPost' });
    const before = await line();
    expect(before, 'red: a message about Mailpit is named the password answer').not.toContain(
      'answered there by roto in message mailpitOk22',
    );
    for (const m of ['mailpitShort', 'meetingShort', 'lowerKey223', 'adsEmail', 'okOther'])
      expect(before, m).not.toContain(`answered there by roto in message ${m}`);
    expect((await facts(a.q)).asked?.reply).toBeUndefined();

    await said(
      a,
      roto,
      'pwdSubject228',
      'Mật khẩu tạm gửi qua email cho từng người, hết hạn sau 24 giờ',
      8,
    );
    expect(await line()).toContain('answered there by roto in message pwdSubject228');
  });

  it('c14: a later message placed on the ask’s point is its answer, whatever was posted between', async () => {
    const a = await asked(
      '@roto anh cho em biết mật khẩu tạm hết hạn sau bao lâu ạ?',
      'How long does a temporary password last?',
      'ba9b76ac-0000-4000-8000-000000000227',
    );
    await said(
      a,
      'master',
      'mailpitStaging224',
      '@roto Mailpit có giữ mail quá 7 ngày không anh?',
      3,
    );
    await said(a, roto, 'pwdPlacedReply227', '24 giờ thôi em', 6);
    expect(await line()).not.toContain('answered there by roto in message pwdPlacedReply227');

    const transcript = async (ext: string) => {
      const [had] = await rows<{ id: string }>(
        sql`SELECT id FROM conversation_messages WHERE external_id = ${ext} LIMIT 1`,
      );
      if (had) return had.id;
      const [made] = await rows<{ id: string }>(sql`
        INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id)
        VALUES (${a.conversation}::uuid, (SELECT COALESCE(max(seq), 0) + 1 FROM conversation_messages WHERE conversation_id = ${a.conversation}::uuid),
                'user', 'x', ${ext}) RETURNING id`);
      return String(made?.id);
    };
    const askMessage = await transcript(a.messageId);
    const replyMessage = await transcript('pwdPlacedReply227');
    const [node] = await rows<{ id: string }>(sql`
      INSERT INTO conversation_nodes (conversation_id, project_id, kind, statement, visibility, born_message_id)
      VALUES (${a.conversation}::uuid, ${w.projectId}::uuid, 'question', 'how long a temporary password lasts', 'group', ${askMessage}::uuid)
      RETURNING id`);
    await db.execute(sql`
      INSERT INTO conversation_asks (conversation_id, project_id, person_key, person_label, subject, subject_key, statement, node_id, state, visibility, sent_at, sent_message_id)
      VALUES (${a.conversation}::uuid, ${w.projectId}::uuid, 'ext:rocketchat:u-roto', 'roto', 'temporary password life', 'temporary-password-life',
              'how long a temporary password lasts', ${node?.id}::uuid, 'sent', 'group', now(), ${askMessage}::uuid)`);
    await db.execute(sql`
      INSERT INTO conversation_placements (conversation_id, message_id, ord, act, node_id, fingerprint)
      VALUES (${a.conversation}::uuid, ${replyMessage}::uuid, 1, 'attach', ${node?.id}::uuid, 'planted')`);
    expect(await line()).toContain('answered there by roto in message pwdPlacedReply227');
  });
});
