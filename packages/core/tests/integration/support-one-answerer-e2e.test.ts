// @direct-test-of packages/core/src/support/one-answerer.ts
// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/support/master-voice-reach.ts
// @direct-test-of packages/core/src/support/master-thread-read.ts
// @direct-test-of packages/core/src/support/master-voice-push.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { warmColdRooms } from '../../src/support/index.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeOnReach, untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
// rid: two projects' room sessions; rid2: a master beside a session; rid3: one binding, two masters
const p = { desk: '', mail: '', shop: '', depot: '', till: '', bank: '' };
type Name = keyof typeof p;

const bindingOf = (projectId: string, rid: string, more: Record<string, unknown> = {}) => ({
  projectId,
  role: 'service',
  target: { provider: 'rocketchat', rids: [rid], support: { readers: 'users' }, ...more },
});

async function settled(rid: string, id: string, records: number): Promise<void> {
  const held = async () =>
    (
      await rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
         WHERE r.rid = ${rid} AND a.kind = 'message_in' AND a.external_id = ${id}`)
    )[0]?.n;
  await expect.poll(held, { timeout: 20_000 }).toBe(records);
  await untilReceived();
  await new Promise((r) => setTimeout(r, 1_500));
  await expect.poll(() => w.box.idle(), { timeout: 20_000 }).toBe(true);
}

const takers = async (id: string) =>
  (
    await rows<{ slug: string }>(sql`
      SELECT p.slug FROM support_actions a JOIN projects p ON p.id = a.project_id
       WHERE a.kind = 'message_in' AND a.external_id = ${id} AND a.output ? 'receiver'`)
  ).length;

const repliesIn = (rid: string, thread: string) =>
  chat.linesIn(rid).filter((l) => l.tmid === thread).length;

const masterSays = (name: Name, rid: string, thread: string) =>
  api(w.owner, 'POST', `/api/projects/${p[name]}/support/master-posts`, {
    rid,
    thread,
    text: 'It is with us; the answer comes today.',
  });

async function mastersOwed(id: string): Promise<Name[]> {
  const owed: Name[] = [];
  for (const name of Object.keys(p) as Name[]) {
    if ((await roomMessagesOwed(p[name])).some((m) => m.messageId === id)) owed.push(name);
  }
  return owed;
}

beforeAll(async () => {
  await w.start();
  w.box.receiverModel = placeOnReach;
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  for (const name of Object.keys(p) as Name[]) {
    p[name] = w.projectId;
    if (name !== 'desk') {
      const made = await createTestProject(w.ownerId, { orgId: String(home?.org_id), name });
      p[name] = made.id;
      await addProjectMember(made.id, w.ownerId, 'owner');
      await bindTestRunner(made.id, w.box.deviceId);
    }
    await rows(sql`UPDATE projects SET slug = ${`${name}-team`} WHERE id = ${p[name]}::uuid`);
  }
  await rows(sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${w.box.deviceId}`);
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Support bot',
    config: { serverUrl: chat.serverUrl },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      bindingOf(p.desk, chat.rid),
      bindingOf(p.mail, chat.rid),
      bindingOf(p.shop, chat.rid2, { masterVoice: { projects: ['shop-team'] } }),
      bindingOf(p.depot, chat.rid2),
      bindingOf(p.till, chat.rid3, { masterVoice: { projects: ['till-team', 'bank-team'] } }),
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const { startRocketChatManager } = await import('../../src/integrations/rocketchat/index.js');
  await startRocketChatManager();
  await warmColdRooms();
  await w.settleWarm();
  w.box.model = async (turn, act) => {
    for (const m of turn.messages) {
      if (m.from !== 'forge') await act({ action: 'reply', thread: m.thread, text: 'On its way.' });
    }
  };
}, 120_000);

afterAll(() => w.stop());

describe('one message of a chat room has one answerer', () => {
  it('is answered once where two room sessions hear it', async () => {
    const id = await chat.say(chat.bob, 'Where is order 1453?');
    await settled(chat.rid, id, 2);
    expect(await takers(id)).toBe(1);
    expect(repliesIn(chat.rid, id)).toBe(1);
  });

  it('is answered by the room session or the master, never both', async () => {
    const id = await chat.sayIn(chat.rid2, chat.bob, 'Where is order 1454?');
    await settled(chat.rid2, id, 2);
    expect(await takers(id)).toBe(1);
  });

  it('is owed to the project named first where it names two', async () => {
    const id = await chat.sayIn(chat.rid3, chat.bob, 'Is this for bank-team or till-team?');
    await settled(chat.rid3, id, 1);
    expect(await mastersOwed(id)).toEqual(['bank']);
  });

  it('shows each master who claimed it, and takes a post of another master all the same', async () => {
    const id = await chat.sayIn(chat.rid3, chat.bob, 'Can bank-team refund order 1455?');
    await settled(chat.rid3, id, 1);
    const wake = roomAsksLine((await casesOwedPorts.roomAsksOwed?.(p.bank)) ?? []);
    expect(wake).toMatch(
      /was claimed by bank-team; one answer per message is the masters' discipline/,
    );
    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${p.till}/support/master-posts/threads/${id}?rid=${chat.rid3}`,
    );
    expect(read.body.posts, JSON.stringify(read.body)).toMatchObject([
      { by: 'member', claimedBy: 'bank-team' },
    ]);
    for (const name of ['till', 'bank'] as const) {
      const post = await masterSays(name, chat.rid3, id);
      expect(post.status, JSON.stringify(post.body)).toBeLessThan(300);
    }
    expect(repliesIn(chat.rid3, id)).toBe(2);
  });
});
