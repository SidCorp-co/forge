import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-tree.ts
// @direct-test-of packages/core/src/support/service.ts
// @direct-test-of packages/core/src/support/prompt.ts
//
// ISS-2041 (REQ-143 BC-3, BC-10): a room answered by its own session reaches the tree through that
// session. The message's head carries the ids the place door takes, the session places under its own
// turn token, a silence on an unplaced message is refused by name, and the shadow report counts the
// placement through the room's own conversation.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();

beforeAll(async () => {
  await w.start();
  await w.bind();
}, 120_000);

afterAll(() => w.stop());

type Head = {
  thread: string;
  message: string;
  tree?: { room: string; message: string; placed: boolean };
};
const headsOf = (text: string): Head[] =>
  text
    .split('\n')
    .filter((l) => l.startsWith('{"thread":'))
    .map((l) => JSON.parse(l) as Head);

describe('a room session places through the tree', () => {
  it('reads the ids, is refused a silence before placing, places, then is silent', async () => {
    await w.settleWarm();
    const seen: Record<string, unknown> = {};
    w.box.model = async (turn, act) => {
      const head = headsOf(turn.text).find((h) => h.tree);
      if (!head?.tree) return;
      seen.head = head.tree;
      seen.before = await act({
        action: 'silent',
        thread: head.thread,
        message: head.message,
        reason: 'thanks',
      });
      const placed = await act({
        action: 'tree',
        thread: head.thread,
        door: 'place',
        payload: {
          message: head.tree.message,
          acts: [{ act: 'open', kind: 'question', statement: 'Whether the shop thanks the team' }],
        },
      });
      seen.placed = placed.isError === false ? 'ok' : JSON.stringify(placed);
      seen.after = await act({
        action: 'silent',
        thread: head.thread,
        message: head.message,
        reason: 'thanks',
      });
    };
    await w.chat.say(w.chat.alice, 'thanks all');
    await expect.poll(() => seen.after, { timeout: 20_000 }).toBeDefined();
    expect(seen.head).toMatchObject({ placed: false });
    expect(refusalCodes(seen.before as Record<string, unknown>)).toContain('SUPPORT_REFUSED');
    expect(JSON.stringify(seen.before)).toContain('TREE_MESSAGE_NOT_PLACED');
    expect(seen.placed).toBe('ok');
    expect((seen.after as { isError: boolean }).isError, JSON.stringify(seen.after)).toBe(false);
    const shadow = await api(
      w.owner,
      'GET',
      `/api/conversations/tree-shadow?project=${w.projectId}`,
    );
    expect(shadow.status, JSON.stringify(shadow.body)).toBe(200);
    expect(shadow.body).toMatchObject({ placements: { total: 1 }, rooms: { withTree: 1 } });
  });
});
