// @direct-test-of packages/core/src/support/room-day.ts
// ISS-2288 c141 (FB-1800): Forge-Communicate's window 2026-12-29T01:00:15Z..2026-12-30T01:00:15Z read
// WOke0B2gIQccGn66N as answered only because a settle of a wait notice came later in its thread.
import { describe, expect, it } from 'vitest';
import { roomDayOf } from './room-day.js';
import { MASTER_POST, MASTER_SETTLE } from './thread-answer.js';

const since = new Date('2026-12-29T01:00:15Z');
const until = new Date('2026-12-30T01:00:15Z');
const thread = 'fvj8xArGJnMQs4iST';
const owner = {
  id: 'a-owner',
  thread,
  message: 'WOke0B2gIQccGn66N',
  at: new Date('2026-12-29T13:02:00Z'),
};
const day = (answers: Parameters<typeof roomDayOf>[0]['answers']) =>
  roomDayOf({ since, until, replies: [], reAsked: new Set(), owner: [owner], answers })
    .ownerWaiting;
const at = (iso: string) => new Date(iso);

describe("the room's day reads an owner's message answered only by what answers it (c141)", () => {
  it('a settle of another wait in the thread leaves it waiting to the end of the window', () => {
    const [w] = day([
      {
        thread,
        message: null,
        at: at('2026-12-29T13:10:00Z'),
        tool: MASTER_SETTLE,
        named: ['a-notice'],
      },
    ]);
    expect(w).toMatchObject({ message: 'WOke0B2gIQccGn66N', answeredAt: null, minutes: 718 });
  });

  it('a settle first and a real answer later gives the time of the real answer', () => {
    const [w] = day([
      {
        thread,
        message: null,
        at: at('2026-12-29T13:10:00Z'),
        tool: MASTER_SETTLE,
        named: ['a-notice'],
      },
      { thread, message: 'M2', at: at('2026-12-29T23:37:00Z'), tool: MASTER_POST, named: [] },
    ]);
    expect(w).toMatchObject({ answeredAt: '2026-12-29T23:37:00.000Z', minutes: 635 });
  });

  it('a settle naming the message answers it, and a session reply in the thread does too', () => {
    expect(
      day([
        {
          thread,
          message: null,
          at: at('2026-12-29T13:10:00Z'),
          tool: MASTER_SETTLE,
          named: ['a-owner'],
        },
      ]),
    ).toEqual([]);
    expect(
      day([{ thread, message: 'R', at: at('2026-12-29T13:05:00Z'), tool: null, named: [] }]),
    ).toEqual([]);
  });
});
