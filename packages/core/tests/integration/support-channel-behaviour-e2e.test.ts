import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { servedGuideBody } from '../../src/guides/index.js';
import { ROOM_AGENT_GUIDE } from '../../src/guides/room-agent-guide.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { carol, code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { bindSecondRoom } from '../helpers/support-second-room.js';

// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/tests/helpers/support-session-box.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/support/store.ts
// @direct-test-of packages/core/src/support/tool.ts
// @direct-test-of packages/core/src/support/acts.ts
// @direct-test-of packages/core/src/support/channel-read.ts
// @direct-test-of packages/core/src/support/service.ts
// @direct-test-of packages/core/src/support/thread-requests.ts
// @direct-test-of packages/core/src/support/inbound.ts
//
// REQ-77 r1 part 2 (ISS-764), how a project's channel agent answers: its members, roles, rules and
// routes are each group's channel record (BC-5); it is told whom a message is for and whether
// Technical already answered, and to reply only when asked (BC-6); to find the cause first (BC-7);
// it posts one result per request, in the asker's thread, top level only by announcement (BC-8);
// and keeps the three routes apart (BC-9). The world is support-agent-world's.

const w = new AgentWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
}, 120_000);

afterAll(() => w.stop());

describe('REQ-77 BC-5: its members, roles, rules and routes come from its group’s channel record', () => {
  it('briefs the room’s own record, and a second room’s record is its own sibling’s alone', async () => {
    await w.hear(
      () => chat.say(carol, 'From now on answer shop users in Vietnamese'),
      async (_t, act, message) => {
        const m = message();
        await act({
          action: 'rule',
          thread: m.thread,
          message: m.message,
          text: 'Answer shop users in Vietnamese.',
        });
      },
    );
    const second = await bindSecondRoom(w);
    const put = await api(
      w.owner,
      'PUT',
      `/api/projects/${second.projectId}/support/channels/${second.rid}/members/erin`,
      { roles: ['maintenance'], askFor: 'the nightly jobs' },
    );
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const cold = await w.hear(async () => {
      await db.execute(
        sql`UPDATE agent_sessions SET claude_session_id = NULL, runtime_state = 'closed'
             WHERE id IN (SELECT session_id FROM support_rooms WHERE project_id = ${w.projectId}::uuid)`,
      );
      return chat.say(chat.bob, 'are the records read?');
    });
    const text = cold.turn.text;
    expect(text).toContain('Answer shop users in Vietnamese.');
    expect(text).toContain('@carol: Technical');
    expect(text).not.toContain('@erin');
    const turn2 = await w.hear(() => chat.sayIn(second.rid, chat.bob, 'is the export done?'));
    expect(turn2.turn.text).toContain('@erin: Maintenance');
    expect(turn2.turn.text).not.toContain('@carol');
    expect(turn2.turn.text).not.toContain('Answer shop users in Vietnamese.');
  });

  it('is told the record again on its next turn once it changed', async () => {
    expect((await w.confirm('frank', { roles: ['product'], askFor: 'priorities' })).status).toBe(
      200,
    );
    const next = await w.hear(() => chat.say(chat.bob, 'is the export done?'));
    expect(next.turn.text).toContain('The channel record changed');
    expect(next.turn.text).toContain('@frank');
  });
});

describe('REQ-77 BC-6: it replies when asked or told of a problem, and is silent otherwise', () => {
  it('is briefed to stay silent on chatter, on messages for others, and where Technical answered', () => {
    // ISS-1251: the brief is a map naming the room agent's guide, which carries this detail
    expect(w.brief()).toContain('support.guide {}');
    const text = `${w.brief()}\n\n${servedGuideBody(ROOM_AGENT_GUIDE)}`;
    expect(text).toContain(
      'When a message asks you something or reports a problem: post one result',
    );
    expect(text).toContain(
      'When a message is chatter or thanks, is for someone else (`to` others)',
    );
    expect(text).toContain('`to` "others" marks one written for someone else');
    expect(text).toContain('`technicalAnswered` true one a Technical member already answered');
  });
});

describe('REQ-77 BC-7: it finds the cause before it replies to a problem', () => {
  it('is briefed to read the logs, the code and the data, and to say only what it confirmed', () => {
    // ISS-1251: the brief is a map naming the room agent's guide, which carries this detail
    expect(w.brief()).toContain('support.guide {}');
    const text = `${w.brief()}\n\n${servedGuideBody(ROOM_AGENT_GUIDE)}`;
    expect(text).toContain('find its cause: the logs');
    expect(text).toContain('the code and history in your checkout');
    expect(text).toContain('the data the granted tools return');
    expect(text).toContain('Say only what the check confirmed');
    expect(text).toContain('name what you could not check as unchecked, never as a guess');
  });
});

describe('REQ-77 BC-8: it posts results only, one per request, in the asker’s thread', () => {
  it('answers a request from another thread in the thread that keeps the matter, and refuses a request it never had', async () => {
    const matter = await w.hear(
      () => chat.say(chat.bob, 'the CTV design permission is broken'),
      async (_t, act, message) => {
        const m = message();
        await act({ action: 'reply', thread: m.thread, text: 'Fixed: CTVs design again.' });
      },
    );
    const out: Record<string, Record<string, unknown>> = {};
    const asked = await w.hear(
      () => chat.say(chat.bob, 'which designs did it hit in the last 24 hours?'),
      async (_t, act, message) => {
        const request = { thread: message().thread, message: message().message };
        const answer = { action: 'reply', thread: matter.id, request };
        out.first = await act({ ...answer, text: 'Three designs: D-11, D-12 and D-19.' });
        out.none = await act({
          ...answer,
          request: { thread: request.thread, message: 'NoSuchMessage1' },
          text: 'D-11 again.',
        });
      },
    );
    // [REQUEST_FIELD_REFUSED] before the fix: a reply could not name the request it answered
    expect(out.first?.isError, JSON.stringify(out.first)).toBe(false);
    expect(code(out.none as Record<string, unknown>)).toBe('SUPPORT_ONE_RESULT_PER_REQUEST');
    await expect.poll(() => w.threadLines(chat.rid, matter.id).length, { timeout: 10_000 }).toBe(2);
    expect(w.threadLines(chat.rid, matter.id).map((l) => l.text)).toEqual([
      'Fixed: CTVs design again.',
      'Three designs: D-11, D-12 and D-19.',
    ]);
    expect(w.threadLines(chat.rid, asked.id)).toEqual([]);
    // the request reads answered where it was asked, by the post in the matter's thread
    const [answered] = await rows<{ at: string | null }>(sql`
      SELECT output->>'answeredAt' AS at FROM support_actions
       WHERE project_id = ${w.projectId}::uuid AND kind = 'message_in' AND external_id = ${asked.id}`);
    expect(answered?.at).toEqual(expect.any(String));
  });

  it('posts at the top level only by announcement, one an hour, naming nobody', async () => {
    let out: Record<string, unknown> = {};
    let again: Record<string, unknown> = {};
    let named: Record<string, unknown> = {};
    let topLevel: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'is the shop down for everybody?'),
      async (_t, act) => {
        // a reply with no thread is no shape the tool takes
        topLevel = await act({ action: 'reply', text: 'The shop is down for everybody.' });
        named = await act({ action: 'announce', rid: chat.rid, text: '@alice the shop is down' });
        out = await act({
          action: 'announce',
          rid: chat.rid,
          text: 'The shop is back from 10:00.',
        });
        again = await act({ action: 'announce', rid: chat.rid, text: 'The shop is back again.' });
      },
    );
    expect(topLevel.isError, JSON.stringify(topLevel)).toBe(true);
    expect(code(named)).toBe('SUPPORT_MENTION_REFUSED');
    expect(out.isError, JSON.stringify(out)).toBe(false);
    expect(code(again)).toBe('SUPPORT_ANNOUNCE_LIMIT');
    const top = chat.linesIn(chat.rid).filter((l) => !l.tmid);
    expect(top.map((l) => l.text)).toEqual(['The shop is back from 10:00.']);
  });
});

describe('REQ-77 BC-9: routes never mix', () => {
  it('files a Forge problem as Forge feedback and posts nothing in the channel', async () => {
    let out: Record<string, unknown> = {};
    let withMember: Record<string, unknown> = {};
    const asked = await w.hear(
      () => chat.say(chat.bob, 'the status page shows the wrong release'),
      async (_t, act, message) => {
        const m = message();
        const before = chat.linesIn(chat.rid).length;
        withMember = await act({
          action: 'route',
          thread: m.thread,
          to: 'forge',
          member: 'carol',
          title: 'The status page shows the wrong release',
          text: 'The release page names the previous release.',
        });
        out = await act({
          action: 'route',
          thread: m.thread,
          to: 'forge',
          title: 'The status page shows the wrong release',
          text: 'The release page names the previous release.',
        });
        expect(chat.linesIn(chat.rid).length).toBe(before);
      },
    );
    expect(withMember.isError, JSON.stringify(withMember)).toBe(true);
    expect(out.isError, JSON.stringify(out)).toBe(false);
    expect(String(out.feedbackKey)).toMatch(/^FB-\d+$/);
    const filed = await rows<{ title: string }>(
      sql`SELECT title FROM feedback WHERE project_id = ${w.home}::uuid`,
    );
    expect(filed.map((f) => f.title)).toEqual(['The status page shows the wrong release']);
    expect(w.threadLines(chat.rid, asked.id)).toEqual([]);
  });

  it('asks one Technical member for a technical act and one Product member for a business rule, and no one else', async () => {
    const outs: Record<string, Record<string, unknown>> = {};
    const asked = await w.hear(
      () => chat.say(chat.bob, 'we need the mail host moved, and a refund rule'),
      async (_t, act, message) => {
        const m = message();
        outs.technical = await act({
          action: 'route',
          thread: m.thread,
          to: 'technical',
          member: 'carol',
          text: 'please move the mail host',
        });
        // a Product member is not a technical route, and a User is neither
        outs.mixed = await act({
          action: 'route',
          thread: m.thread,
          to: 'technical',
          member: 'alice',
          text: 'please move the mail host',
        });
        outs.user = await act({
          action: 'route',
          thread: m.thread,
          to: 'product',
          member: 'bob',
          text: 'what should refunds do?',
        });
        outs.product = await act({
          action: 'route',
          thread: m.thread,
          to: 'product',
          member: 'alice',
          text: 'what should refunds do?',
        });
      },
    );
    expect(outs.technical?.isError, JSON.stringify(outs.technical)).toBe(false);
    expect(code(outs.mixed)).toBe('SUPPORT_ROUTE_ROLE');
    expect(code(outs.user)).toBe('SUPPORT_ROUTE_ROLE');
    expect(outs.product?.isError, JSON.stringify(outs.product)).toBe(false);
    expect(w.threadLines(chat.rid, asked.id).map((l) => l.text)).toEqual([
      '@carol please move the mail host',
      '@alice what should refunds do?',
    ]);
  });
});
