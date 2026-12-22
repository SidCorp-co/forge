import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { deliverWaiting } from '../../src/support/dispatch.js';
import { tellProjectResults } from '../../src/support/result.js';
import { insertAction } from '../../src/support/store.js';
import { threadConversation } from '../../src/support/thread-conversation.js';
import { createTestFeedback, createTestIssue, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { TurnMessage } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/store.ts
// @direct-test-of packages/core/src/support/result.ts
// @direct-test-of packages/core/src/support/promise-watch.ts
// @direct-test-of packages/core/src/support/dispatch.ts
// @direct-test-of packages/core/src/support/live-claims.ts
// @direct-test-of packages/core/src/support/service.ts
// @direct-test-of packages/core/src/support/acts.ts
// @direct-test-of packages/core/src/support/prompt.ts
//
// ISS-1117: a result note core hands a channel agent opens one post in its thread, counted from when
// it was handed, and the notes one thread holds together are handed as one turn. ISS-1123: a post
// saying what is or is not live stands only on a release read of the same turn, the session's own or
// a note core handed it in that turn; without one it is refused by name and nothing is posted.

const _ASKED_LIVE = 'AdminHub 0.17.0 đã lên production chưa?'; // i18n-allow: the asker's question, as written
const _NOT_LIVE = '0.17.0 chưa lên production'; // i18n-allow: the claim posted from memory on 2026-11-07
const _ASKED_AGAIN = 'kiểm tra lại giúp mình?'; // i18n-allow: the asker's follow-up, as written
const _ASKED_ORDER = 'Đơn 4321 sao rồi?'; // i18n-allow: the asker's question, as written
const _ORDER_STATE = 'Đơn 4321 đang vận chuyển, chưa có mã vận đơn.'; // i18n-allow: an order's state, no release claim

const w = new AgentWorld();
let chat: StandInRocketChat;
let roomId = '';
let _slug = '';

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  const [room] = await rows<{ id: string }>(sql`
    SELECT id FROM support_rooms WHERE project_id = ${w.projectId}::uuid AND rid = ${chat.rid}`);
  roomId = String(room?.id);
  const [project] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  _slug = String(project?.slug);
}, 120_000);

afterAll(() => w.stop());

/** A result note as `result.ts` records it, in `thread`; handed on only where `hand` says. */
async function _note(thread: string, fb: string, hand = false): Promise<void> {
  await insertAction({
    roomId,
    projectId: w.projectId,
    conversationId: await threadConversation(roomId, thread),
    thread,
    kind: 'message_in',
    actorKind: 'core',
    input: {
      note: `${fb}, recorded from this thread, is live now. Post its result in this thread.`,
    },
    externalId: `result:${fb}`,
  });
  if (hand) await deliverWaiting(roomId);
}

describe('ISS-1117: a result note opens one post in its thread', () => {
  it('hands the result notes one pass records for a thread to the session as one turn', async () => {
    const asked = await w.hear(
      () => chat.say(chat.bob, 'are the invoice exports fixed?'),
      async (_t, act, m) => {
        await act({ action: 'reply', thread: m().thread, text: 'Recorded for the team.' });
      },
    );
    const thread = asked.id;
    await w.settleWarm();
    // three items recorded from the thread, each routed to an issue that has now landed
    for (const seq of [21, 22, 23]) {
      const issue = await createTestIssue(w.projectId, w.ownerId, 8000 + seq, {
        status: 'open',
        createdAt: new Date(),
      });
      await createTestFeedback(w.projectId, w.ownerId, seq, [issue.id]);
      await withKernelMarker(db, (tx) =>
        tx.execute(
          sql`UPDATE issues SET status = 'closed', merged_at = now() WHERE id = ${issue.id}::uuid`,
        ),
      );
      await db.execute(sql`
        INSERT INTO support_feedback_links (feedback_id, room_id, project_id, thread, last_phase)
        SELECT id, ${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'triaged'
          FROM feedback WHERE project_id = ${w.projectId}::uuid AND fb_seq = ${seq}`);
    }
    const turns: TurnMessage[][] = [];
    let out: Record<string, unknown> = {};
    w.box.model = async (turn, act) => {
      const notes = turn.messages.filter((m) => m.from === 'forge' && m.thread === thread);
      if (notes.length === 0) return;
      turns.push(notes);
      if (turns.length === 1) {
        out = await act({ action: 'reply', thread, text: 'All three are fixed for you now.' });
      }
    };
    expect(await tellProjectResults(w.projectId)).toBe(3);
    await expect.poll(() => turns.length, { timeout: 20_000 }).toBeGreaterThan(0);
    await w.settleWarm();
    // the planted red: before ISS-1117 the first note started a turn alone and the rest followed it
    expect(turns.map((t) => t.length)).toEqual([3]);
    expect(out.isError, JSON.stringify(out)).toBe(false);
  });
});

describe('ISS-1091: a read-only request comes back with what was found', () => {
  it('hands the session the team’s last note on the carrying issue, scrubbed, with the result', async () => {
    const asked = await w.hear(
      () => chat.say(chat.bob, 'read the ShipResolve config on hub-cnw and tell me'),
      async (_t, act, m) => {
        await act({ action: 'reply', thread: m().thread, text: 'Recorded for the team.' });
      },
    );
    const thread = asked.id;
    await w.settleWarm();
    const found = 'hub-cnw ShipResolve reads retries 3 and a 30 second timeout; hub-lsm the same.';
    const issue = await createTestIssue(w.projectId, w.ownerId, 8091, {
      status: 'open',
      createdAt: new Date(),
    });
    await createTestFeedback(w.projectId, w.ownerId, 91, [issue.id]);
    await db.execute(sql`
      INSERT INTO comments (issue_id, author_id, body, created_at)
      VALUES (${issue.id}, ${w.ownerId}, 'Reading the config now.', now() - interval '2 minutes'),
             (${issue.id}, ${w.ownerId}, ${found}, now() - interval '1 minute')`);
    await withKernelMarker(db, (tx) =>
      tx.execute(
        sql`UPDATE issues SET status = 'closed', merged_at = now() WHERE id = ${issue.id}::uuid`,
      ),
    );
    await db.execute(sql`
      INSERT INTO support_feedback_links (feedback_id, room_id, project_id, thread, last_phase)
      SELECT id, ${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'triaged'
        FROM feedback WHERE project_id = ${w.projectId}::uuid AND fb_seq = 91`);
    const handed: string[] = [];
    w.box.model = async (turn, act) => {
      const notes = turn.messages.filter((m) => m.from === 'forge' && m.thread === thread);
      if (notes.length === 0) return;
      handed.push(...notes.map((n) => n.text));
      await act({ action: 'reply', thread, text: 'The retries are 3 and the timeout 30 seconds.' });
    };
    expect(await tellProjectResults(w.projectId)).toBe(1);
    await expect.poll(() => handed.length, { timeout: 20_000 }).toBeGreaterThan(0);
    await w.settleWarm();
    // the planted red: the note said only that FB-91 was live, with nothing found to post
    expect(handed.join('\n')).toContain(`What was found or written last on it`);
    expect(handed.join('\n')).toContain(found);
    expect(handed.join('\n')).not.toContain('Reading the config now.');
  });
});
