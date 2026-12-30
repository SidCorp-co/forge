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

describe('ISS-2282 c49: an earlier post that put an open question without naming it is recorded as its ask', () => {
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
