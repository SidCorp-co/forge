import { REPLY_RUBRIC } from '@forge/contracts/support-reply-audit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { auditReply } from '../../src/support/reply-audit/index.js';
import { type JudgeModel, LANGUAGE_JUDGE_SYSTEM } from '../../src/support/semantic-judge.js';
import { roomsOfProject } from '../../src/support/store.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/reply-audit/audit.ts
// @direct-test-of packages/core/src/support/semantic-judge.ts
//
// ISS-1443, ISS-1717 c17: in a room whose project writes English, the rubric's language line is read by
// the model against the message answered, and no code tells a reply's language (ISS-1451). The stand-in
// model answers only from what the audit handed it.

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

/** The member asks in a new thread and the session replies `text`, audited by nobody yet. */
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

describe('a reply is judged for language against the message it answers', () => {
  it('fails the language line on an English reply to a Vietnamese writer in an English room, and passes a Vietnamese one', async () => {
    const asked = 'Anh ơi, đơn PN-0412 bị trùng phiếu nhập, kiểm tra giúp anh.'; // i18n-allow: a Vietnamese writer
    const handed: string[] = [];
    const model: JudgeModel = async ({ system, user }) => {
      if (system !== LANGUAGE_JUDGE_SYSTEM) return { ok: false, why: 'not the question here' };
      handed.push(user);
      const [message = '', posted = ''] = user.split('\n\nThe reply:\n');
      const vi = (t: string) => /[ăâđêôơư]/iu.test(t);
      const keeps = !system.includes(REPLY_RUBRIC.language) || vi(posted) === vi(message);
      return { ok: true, text: JSON.stringify({ keeps, reason: 'x' }), model: 'stand-in' };
    };
    const judged = async (text: string) => {
      const { thread, message } = await replied(asked, text);
      const [room] = await roomsOfProject(w.projectId);
      if (!room) throw new Error('no room');
      const got = await auditReply(room, { thread, message, failed: [] }, model);
      if (!got.ok) throw new Error(JSON.stringify(got));
      return got.value;
    };
    const vi_ = await judged('Dạ phiếu PN-0412 bị trùng, em đã ghi lại ạ.'); // i18n-allow: the writer's language
    expect(vi_).toMatchObject({ verdict: 'pass', failed: [] });
    const en = await judged('I noted the duplicate receipt PN-0412.');
    expect(en).toMatchObject({ verdict: 'fail', failed: ['language'] });
    expect(en.findings[0]?.why).toContain('not in the language of the message it answers');
    expect(handed.at(-1)).toContain(`The message answered:\n${asked}`);
  }, 120_000);
});
