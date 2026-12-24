// @direct-test-of packages/core/src/support/routing-signals.ts
// ISS-1564: a message in a thread an operations room's binding records for a project is handed that
// project as a fact before the model decides; one in an unrecorded thread is handed nothing.
// Synthetic rooms and text only: no real message is read.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../assistant/index.js', () => ({ resolveSpeaker: async () => ({ linked: false }) }));
vi.mock('../db/client.js', () => ({ db: { execute: async () => [] } }));
vi.mock('./ops-scope.js', () => ({
  projectsInScope: async () => [
    { id: 'p-1', slug: 'gwork' },
    { id: 'p-2', slug: 'forge' },
  ],
}));
vi.mock('./thread.js', () => ({
  roomAuth: async () => ({ namespace: 'chat.example' }),
  projectSlugsOfRecordedThreads: async () =>
    new Map([
      ['THREAD-GWORK', ['gwork']],
      ['THREAD-GONE', ['not-in-scope']],
      ['THREAD-BOTH', ['gwork', 'forge']],
    ]),
}));

import { routingSignalsOf } from './routing-signals.js';
import type { ActionRow, RoomRow } from './store.js';

const room = {
  id: 'r-1',
  kind: 'operations',
  scope: 'forge',
  bindingId: 'b-1',
  rid: 'RID',
} as RoomRow;
const message = (id: string, thread: string): ActionRow =>
  ({ id, thread, actorKind: 'member', actorKey: 'owner-key', kind: 'message_in' }) as ActionRow;

describe('an operations room hands a recorded project thread its project (ISS-1564)', () => {
  it('routes a message in a recorded thread to that project, whatever name the sender uses', async () => {
    const got = await routingSignalsOf(room, [message('m-1', 'THREAD-GWORK')]);
    // red before the fix: an operations room was handed no routing, so the model guessed a project or none
    expect(
      got.get('m-1'),
      'OPS_RECORDED_THREAD_UNROUTED: message in a recorded thread has no routing project',
    ).toEqual({
      threadProject: 'gwork',
    });
  });

  it('hands nothing for an unrecorded thread or a recorded project outside the room’s scope', async () => {
    const got = await routingSignalsOf(room, [
      message('m-2', 'THREAD-OTHER'),
      message('m-3', 'THREAD-GONE'),
    ]);
    expect(got.size).toBe(0);
  });

  it('hands a thread two projects record both of them, never one (ISS-2193)', async () => {
    const got = await routingSignalsOf(room, [message('m-4', 'THREAD-BOTH')]);
    expect(got.get('m-4')).toEqual({ threadProjects: ['gwork', 'forge'] });
  });
});
