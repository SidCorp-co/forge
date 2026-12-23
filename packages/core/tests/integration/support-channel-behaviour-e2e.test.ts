import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { rows } from '../helpers/factories.js';
import { guideWithCards, ROOM_AGENT_GUIDE } from '../helpers/room-agent-guide.fixture.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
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

describe('REQ-77 BC-7: it finds the cause before it replies to a problem', () => {
  it('is briefed to read the logs, the code and the data, and to say only what it confirmed', () => {
    // ISS-1251: the brief is a map naming the room agent's guide, which carries this detail
    expect(w.brief()).toContain('support.guide {}');
    const text = `${w.brief()}\n\n${guideWithCards(ROOM_AGENT_GUIDE)}`;
    expect(text).toContain('find its cause: the logs');
    expect(text).toContain('the code and history in your checkout');
    expect(text).toContain('the data the granted tools return');
    expect(text).toContain('Say only what the check confirmed');
    expect(text).toContain('name what you could not check as unchecked, never as a guess');
  });
});

describe('REQ-77 BC-8: it posts results only, one per request, in the asker’s thread', () => {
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
