// ISS-1977: a parked question's thread is a note in the room's record; its refusal names the answer door.
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/access.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({ handed: new Set<string>() }));

vi.mock('./question-task.js', () => ({
  roomHandedQuestion: async (rs: { room: unknown }[], t: string) =>
    world.handed.has(t) ? (rs[0] ?? null) : null,
}));
vi.mock('./thread-conversation.js', () => ({ threadConversation: async () => null }));
vi.mock('../integrations/rocketchat/index.js', async (orig) => ({
  ...(await orig<object>()),
  fetchMessage: async () => null,
}));
vi.mock('./thread.js', () => ({ roomAuth: async () => ({ auth: {}, namespace: 'n' }) }));

const room = { id: 'r1', rid: 'RID', connectionId: 'c1' } as unknown as RoomRow;
const rooms = [{ room, team: true }] as never;

describe('a parked question thread (ISS-1977)', () => {
  beforeEach(() => world.handed.clear());

  it('resolves to its room, with no conversation, so master-tells finds it', async () => {
    world.handed.add('question-q1-1');
    const { roomOfThread } = await import('./master-post.js');
    const found = await roomOfThread(rooms, undefined, 'question-q1-1');
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value.conversationId).toBeNull();
  });

  it('stays unknown where no round was handed under that name', async () => {
    const { roomOfThread } = await import('./master-post.js');
    const found = await roomOfThread(rooms, undefined, 'question-q1-9');
    expect(found.ok).toBe(false);
    if (!found.ok) {
      expect(found.refusals[0]?.code).toBe('SUPPORT_THREAD_UNKNOWN');
      expect(found.refusals[0]?.detail).toContain('POST /api/questions/q1/answer');
    }
  });

  it('names no answer route for a thread that is no question thread', async () => {
    const { roomOfThread } = await import('./master-post.js');
    const found = await roomOfThread(rooms, undefined, 'not-a-question');
    expect(found.ok ? '' : found.refusals[0]?.detail).not.toContain('/api/questions');
  });

  it('names the master doors in the room-session refusal', async () => {
    const { MASTER_DOORS } = await import('./access.js');
    expect(MASTER_DOORS).toContain('/api/questions/<id>/answer');
    expect(MASTER_DOORS).toContain('master-tells');
    expect(MASTER_DOORS).toContain('technical-needs');
  });
});
