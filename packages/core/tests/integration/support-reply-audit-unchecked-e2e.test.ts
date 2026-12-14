/**
 * ISS-1819: the reply audit names a second reply in an answered thread only on the semantic judge's
 * reading. Where the judge cannot run, the audit names the check as unchecked and keeps no verdict.
 *
 * @direct-test-of packages/core/src/support/reply-audit/audit.ts
 * @direct-test-of packages/core/src/support/reply-audit/judge.ts
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
type Audit = { status: number; body: Record<string, unknown> };

const verdicts = () =>
  rows<{ message: string; verdict: string }>(
    sql`SELECT message, verdict FROM support_reply_verdicts WHERE project_id = ${w.projectId}::uuid`,
  );

beforeAll(async () => {
  await w.start();
  await w.bind();
  chat = w.chat as StandInRocketChat;
}, 120_000);

afterAll(() => w.stop());

// ISS-1819: a second reply on an answered thread is named only on the semantic judge's reading. Where the
// judge cannot run (no model answers in this world) a pass is told with what was skipped and kept nowhere,
// so the same message audited again is checked again, never answered with a silent kept pass.
describe('a follow-up whose newness could not be read is no silent pass (ISS-1819)', () => {
  it('names the unchecked one_voice, keeps no verdict, and checks it again on a second audit', async () => {
    await w.settleWarm();
    const outcomes: Audit[] = [];
    let second = '';
    w.box.model = async (turn, act) => {
      const m = turn.messages.find((x) => x.from !== 'forge' && x.text === 'Is the invoice sent?');
      if (!m || outcomes.length > 0) return;
      await act({ action: 'reply', thread: m.thread, text: 'Your invoice was sent.' });
      const posted = await act({
        action: 'reply',
        thread: m.thread,
        text: 'The invoice went to the address on file.',
      });
      second = String(posted.messageId);
      for (let i = 0; i < 2; i++) {
        const res = await fetch(
          `${w.core.base}/api/projects/${w.projectId}/support/session/audits`,
          {
            method: 'POST',
            headers: { authorization: `Bearer ${turn.token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ thread: m.thread, message: second, failed: [] }),
          },
        );
        outcomes.push({ status: res.status, body: (await res.json()) as Record<string, unknown> });
      }
    };
    await chat.say(chat.bob, 'Is the invoice sent?');
    await expect.poll(() => outcomes.length, { timeout: 30_000 }).toBe(2);
    await w.settleWarm();
    w.box.model = async () => {};
    for (const o of outcomes) {
      expect(o.body, JSON.stringify(o.body)).toMatchObject({
        verdict: 'pass',
        already: false,
        unchecked: [{ line: 'one_voice' }],
      });
    }
    expect((await verdicts()).filter((v) => v.message === second)).toEqual([]);
  }, 120_000);
});
