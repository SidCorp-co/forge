import { REPLY_RUBRIC } from '@forge/contracts/support-reply-audit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { auditReply } from '../../src/support/reply-audit/index.js';
import { roomLanguage } from '../../src/support/report-thread.js';
import { type JudgeModel, LANGUAGE_JUDGE_SYSTEM } from '../../src/support/semantic-judge.js';
import { roomsOfProject } from '../../src/support/store.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/reply-audit/audit.ts
// @direct-test-of packages/core/src/support/semantic-judge.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts

const w = new SupportWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.start();
  await seedProjectDocument(w.projectId, w.ownerId, {
    environments: {},
    extra: { contentLanguage: 'en' },
  });
  await w.bind();
  chat = w.chat as StandInRocketChat;
}, 120_000);

afterAll(() => w.stop());

async function replied(ask: string, text: string) {
  await w.settleWarm();
  let message = '';
  w.box.model = async (turn, act) => {
    const m = turn.messages.find((x) => x.from !== 'forge' && x.text === ask);
    if (!m) return;
    message = String((await act({ action: 'reply', thread: m.thread, text })).messageId);
  };
  const thread = await chat.say(chat.bob, ask);
  await w.untilLines((lines) => lines.some((l) => l.tmid === thread && l.text === text));
  await w.settleWarm();
  w.box.model = async () => {};
  return { thread, message };
}

const handed: string[] = [];
const model: JudgeModel = async ({ system, user }) => {
  if (system !== LANGUAGE_JUDGE_SYSTEM) return { ok: false, why: 'not the question here' };
  handed.push(user);
  const [message = '', posted = ''] = user.split('\n\nThe reply:\n');
  const vi = (t: string) => /[\u00C0-\u1EF9]/u.test(t);
  const keeps = !system.includes(REPLY_RUBRIC.language) || vi(posted) === vi(message);
  return { ok: true, text: JSON.stringify({ keeps, reason: 'x' }), model: 'stand-in' };
};

async function judged(ask: string, text: string) {
  const { thread, message } = await replied(ask, text);
  const [room] = await roomsOfProject(w.projectId);
  if (!room) throw new Error('no room');
  const got = await auditReply(room, { thread, message, failed: [] }, model);
  if (!got.ok) throw new Error(JSON.stringify(got));
  return got.value;
}

async function usualLanguage() {
  const [room] = await roomsOfProject(w.projectId);
  if (!room) throw new Error('no room');
  return roomLanguage(room, []);
}

const VIETNAMESE =
  'Anh ơi, đơn PN-0412 bị trùng phiếu nhập, kiểm tra giúp anh.|Dạ phiếu PN-0412 bị trùng, em đã ghi lại ạ.|Dạ phiếu PN-0418 bị trùng, em đã ghi lại ạ.'.split(
    '|',
  ); // i18n-allow: a Vietnamese writer and two replies

describe('a reply is judged for language against the message it answers', () => {
  it('fails the language line on an English reply to a Vietnamese writer in an English room, and passes a Vietnamese one', async () => {
    const [asked = '', inKind = ''] = VIETNAMESE;
    expect(await usualLanguage()).toBe('en');
    expect(await judged(asked, inKind)).toMatchObject({ verdict: 'pass', failed: [] });
    const en = await judged(asked, 'I noted the duplicate receipt PN-0412.');
    expect(en).toMatchObject({ verdict: 'fail', failed: ['language'] });
    expect(en.findings[0]?.why).toContain('not in the language of the message it answers');
    expect(handed.at(-1)).toContain(`The message answered:\n${asked}`);
  }, 120_000);

  it('fails the language line on a Vietnamese reply to an English writer in a Vietnamese room, and passes an English one', async () => {
    await seedProjectDocument(w.projectId, w.ownerId, {
      environments: {},
      extra: { contentLanguage: 'vi' },
    });
    expect(await usualLanguage()).toBe('vi');
    const asked = 'Receipt PN-0418 shows twice, can you check it?';
    expect(await judged(asked, 'Receipt PN-0418 is a duplicate; I noted it.')).toMatchObject({
      verdict: 'pass',
      failed: [],
    });
    const inVi = await judged(asked, VIETNAMESE[2] ?? '');
    expect(inVi).toMatchObject({ verdict: 'fail', failed: ['language'] });
    expect(inVi.findings[0]?.why).toContain("the room's usual language is no ground");
    expect(handed.at(-1)).toContain(`The message answered:\n${asked}`);
  }, 120_000);
});
