import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/support/reply-edit.ts
// @direct-test-of packages/core/src/support/edit-cards.ts
// @direct-test-of packages/core/src/support/edit-routes.ts
// @direct-test-of packages/core/src/support/post-edit-door.ts
// @direct-test-of packages/core/src/support/post-budget.ts
// @direct-test-of packages/core/src/support/dispatch.ts
// @direct-test-of packages/contracts/src/support-edit.ts
//
// ISS-1535 (REQ-111; owner 2026-12-03): a correction of the room agent's own post edits that post
// and is never a new one. The agent edits a reply of its own in its own thread; a message that is no
// reply of its own, or one in another thread, is refused by name and the room is left as it was.
// The turn that follows a post is handed the thread's posting budget as a fact.

const w = new AgentWorld();

const FIRST = 'The export keeps the size column from tonight.';
const FIXED = 'The export keeps the size column from tonight; re-run old files from Products.';

beforeAll(async () => {
  await w.openAgent();
}, 120_000);

afterAll(() => w.stop());

let thread = '';
let posted = '';

describe('the room agent edits its own post', () => {
  it('replaces the words in the room, stores the corrected line and records the edit with what it replaced', async () => {
    let edited: Record<string, unknown> = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo does the export keep the size column?'),
      async (_t, act, message) => {
        thread = message().thread;
        const replied = await act({ action: 'reply', thread, text: FIRST });
        posted = String(replied.messageId);
        edited = await act({ action: 'edit', thread, message: posted, text: FIXED });
      },
    );
    expect(edited.isError, JSON.stringify(edited)).toBe(false);
    expect(edited).toMatchObject({ messageId: posted, thread, text: FIXED });
    // one post stands in the thread, and it reads the corrected words
    expect(w.threadLines(w.stand.rid, thread).map((l) => [l.id, l.text])).toEqual([
      [posted, FIXED],
    ]);
    const stored = await rows<{ content: string }>(sql`
      SELECT content FROM conversation_messages WHERE external_id = ${posted} AND role = 'assistant'`);
    expect(stored.map((r) => r.content)).toEqual([FIXED]);
    const [act] = await rows<{ kind: string; input: Record<string, unknown> }>(sql`
      SELECT kind, input FROM support_actions WHERE external_id = ${posted} AND tool = 'edit'`);
    expect(act?.kind).toBe('operation');
    expect(act?.input).toMatchObject({ messageId: posted, before: FIRST, text: FIXED });
  });

  it('flags an edit that adds a question, records the flag, and still makes the edit (ISS-1709, planted: no flag without the fix)', async () => {
    const ASKED = `${FIXED} Which do you want: (a) all sizes or (b) only the last one?`;
    let out: Record<string, unknown> = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo and the size list?', thread),
      async (_t, act, message) => {
        out = await act({ action: 'edit', thread, message: posted, text: ASKED });
        await act({ action: 'edit', thread, message: posted, text: FIXED });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(out.isError, JSON.stringify(out)).toBe(false);
    expect(String(out.flag)).toContain('NEW message');
    expect(w.threadLines(w.stand.rid, thread).map((l) => l.text)).toEqual([FIXED]);
    const flagged = await rows<{ output: Record<string, unknown> }>(sql`
      SELECT output FROM support_actions WHERE external_id = ${posted} AND tool = 'edit' AND output ->> 'flag' = 'edit_added_ask'`);
    expect(flagged).toHaveLength(1);
  });

  it('refuses a message that is no reply of its own, naming it, and leaves the room as it was (negative)', async () => {
    let out: Record<string, unknown> = {};
    await w.hear(
      () => w.stand.say(w.stand.alice, '@babo and the colour column?', thread),
      async (_t, act, message) => {
        // the person's own message id, never a post of the agent's
        out = await act({
          action: 'edit',
          thread,
          message: message().message,
          text: 'rewritten by the agent',
        });
        await act({ action: 'silent', thread, message: message().message, reason: 'test' });
      },
    );
    expect(code(out)).toBe('SUPPORT_POST_UNKNOWN');
    expect(w.threadLines(w.stand.rid, thread).map((l) => l.text)).toEqual([FIXED]);
  });

  it('refuses a reply of its own named under another thread (boundary)', async () => {
    let out: Record<string, unknown> = {};
    await w.hear(
      () => w.stand.say(w.stand.bob, '@babo a different matter'),
      async (_t, act, message) => {
        const other = message().thread;
        out = await act({ action: 'edit', thread: other, message: posted, text: 'moved' });
        await act({ action: 'silent', thread: other, message: message().message, reason: 'test' });
      },
    );
    expect(code(out)).toBe('SUPPORT_POST_UNKNOWN');
    expect(w.threadLines(w.stand.rid, thread).map((l) => l.text)).toEqual([FIXED]);
  });
});

describe('the turn is handed the thread’s posting budget as a fact', () => {
  it('names how long ago the agent last posted in the thread and that the person wrote since', async () => {
    const next = await w.hear(() =>
      w.stand.say(w.stand.alice, '@babo thanks, one more thing on the export', thread),
    );
    expect(next.turn.text).toContain('Posting, as facts');
    expect(next.turn.text).toContain('support.edit');
    expect(next.turn.text).toContain(`thread ${thread}: your last post was`);
    expect(next.turn.text).toContain('the person has written since');
  });
});
