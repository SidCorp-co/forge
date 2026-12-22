import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { createTestProject } from '../helpers/factories.js';
import { AgentWorld, agentBlock } from '../helpers/support-agent-world.js';
import type { Act } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// ISS-1602 (REQ-120 BC-4): a room agent's refused drafts teach the post that passes. A refusal names
// the exact span and the passing form; every guard reads each draft and all that tripped come back in
// one refusal; the third refused draft of a turn names the stated handoff, never a reaction alone;
// and a bind names its readers or is refused by name.

const w = new AgentWorld();
let chat: StandInRocketChat;

type Refusal = { code: string; path: string; detail: string };
const refusalsOf = (out: Record<string, unknown>): Refusal[] =>
  ((out.error as { refusals?: Refusal[] } | undefined)?.refusals ?? []) as Refusal[];

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  const users = await w.retarget({
    support: { ...agentBlock([w.devTarget], chat.rid2), readers: 'users' },
  });
  if (users.status >= 300) throw new Error(`binding users: ${JSON.stringify(users.body)}`);
  await w.settleWarm();
}, 120_000);

afterAll(() => w.stop());

describe('ISS-1602: every guard reads each draft and the refusal teaches the passing form', () => {
  it('names both guards, each with its span and one way on, when a draft trips two', async () => {
    let out: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'Đơn của tôi đâu rồi?'),
      async (_t, act: Act, message) => {
        out = await act({
          action: 'reply',
          thread: message().thread,
          text: 'It is not done yet, ISS-89 is still open.',
        });
      },
    );
    const refusals = refusalsOf(out);
    expect(refusals.map((r) => r.code)).toEqual(
      expect.arrayContaining(['SUPPORT_INTERNAL_CODE', 'SUPPORT_INTERIM_POST']),
    );
    const key = refusals.find((r) => r.code === 'SUPPORT_INTERNAL_CODE');
    const interim = refusals.find((r) => r.code === 'SUPPORT_INTERIM_POST');
    expect(key?.detail, JSON.stringify(out)).toContain('ISS-89');
    expect(interim?.detail, JSON.stringify(out)).toContain('not done yet');
  });

  it('names the mention and the other guards in one refusal', async () => {
    let out: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'Cho tôi hỏi về đơn'),
      async (_t, act: Act, message) => {
        out = await act({
          action: 'reply',
          thread: message().thread,
          text: 'Still checking, @here @channel please wait.',
        });
      },
    );
    const refusals = refusalsOf(out);
    expect(refusals.map((r) => r.code)).toEqual(
      expect.arrayContaining(['SUPPORT_MENTION_REFUSED', 'SUPPORT_INTERIM_POST']),
    );
    const mention = refusals.find((r) => r.code === 'SUPPORT_MENTION_REFUSED');
    expect(mention?.detail, JSON.stringify(out)).toContain('@here');
    expect(mention?.detail, JSON.stringify(out)).toContain('@channel');
  });

  it('leaves an MR number to the agent, and still refuses an environment variable name with its span', async () => {
    let out: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'Đã sửa chưa?'),
      async (_t, act: Act, message) => {
        out = await act({
          action: 'reply',
          thread: message().thread,
          text: 'Đã sửa xong, anh thử lại giúp em ạ (PR #123, VIRTUAL_MACHINES_KEY).', // i18n-allow: a fixed reply
        });
      },
    );
    expect(JSON.stringify(refusalsOf(out))).not.toContain('PR #123');
    expect(JSON.stringify(refusalsOf(out))).toContain(
      'environment variable name \\"VIRTUAL_MACHINES_KEY\\"',
    );
  });
});

describe('ISS-1602: the third refused draft of a turn names the stated handoff', () => {
  it('gives no handoff to the first two drafts, the handoff to the third, and following each advice in turn posts', async () => {
    const outs: Record<string, unknown>[] = [];
    let handoff: Record<string, unknown> = {};
    let passing: Record<string, unknown> = {};
    const asked = await w.hear(
      () => chat.say(chat.bob, 'Đơn của tôi bị lỗi gì vậy?'),
      async (_t, act: Act, message) => {
        const thread = message().thread;
        for (const text of [
          'It is not done yet, ISS-89 is open.',
          'Still checking, the token is being rotated.',
          'We are waiting on the team, will report back.',
        ]) {
          outs.push(await act({ action: 'reply', thread, text }));
        }
        // the exact call the third refusal advises
        handoff = await act({
          action: 'case_say',
          title: 'An order the person asked about',
          body: 'Drafts to the person were held back by the room guards; the order needs the master to read it.',
          thread,
          waitOn: { role: 'master' },
        });
        // the draft the first refusal's advice describes: the span gone, plain words, one outcome
        passing = await act({
          action: 'reply',
          thread,
          text: 'Đơn đã được gửi lại, anh bấm Sync lại giúp em ạ.', // i18n-allow: the one outcome
        });
      },
    );
    const details = outs.map((o) =>
      refusalsOf(o)
        .map((r) => r.detail)
        .join(' | '),
    );
    expect(details[0], details[0]).not.toContain('stop redrafting');
    expect(details[1], details[1]).not.toContain('stop redrafting');
    expect(details[2], details[2]).toContain('stop redrafting');
    expect(details[2], details[2]).toContain('support.case_say');
    expect(details[2], details[2]).toContain('never on a reaction alone');
    expect(handoff.isError, JSON.stringify(handoff)).toBe(false);
    expect(passing.isError, JSON.stringify(passing)).toBe(false);
    expect(w.threadLines(chat.rid, asked.id).map((l) => l.text)).toContain(
      'Đơn đã được gửi lại, anh bấm Sync lại giúp em ạ.', // i18n-allow: the one outcome
    );
  });
});

/** A new Rocket.Chat connection binding the group `rid` as a channel agent's, `readers` named or not. */
const bindAgent = (projectId: string, rid: string, readers?: string) =>
  api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Another bot',
    config: { serverUrl: chat.serverUrl },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId,
        role: 'service',
        target: {
          provider: 'rocketchat',
          rids: [rid],
          support: { product: 'Catalog, the shop back office', ...(readers ? { readers } : {}) },
        },
      },
    ],
  });

describe('ISS-1602: a bind names its readers', () => {
  it('refuses a new agent binding without readers, naming the valid values, and takes one that names them', async () => {
    // a project of its own: a project holds one Rocket.Chat binding
    const own = (await createTestProject(w.ownerId)).id;
    const bare = await bindAgent(own, 'GRPnew-room');
    expect(bare.status, JSON.stringify(bare.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(bare.body)).toContain('SUPPORT_ROOM_READERS_MISSING');
    expect(JSON.stringify(bare.body)).toContain('users');
    expect(JSON.stringify(bare.body)).toContain('team');
    const named = await bindAgent(own, 'GRPnew-room', 'team');
    expect(named.status, JSON.stringify(named.body)).toBeLessThan(300);
  });
});
