// @direct-test-of packages/core/src/support/room-tree.ts
import { describe, expect, it } from 'vitest';
import { RECEIVER_HOLD_MS } from './receiver-state.js';
import { receiverReadOf } from './room-tree.js';

// ISS-2111 defects 1-2: the room agent is handed a message after 45 s, the receiver may work 3 min.
const created = new Date('2026-12-24T10:00:00Z');
const later = (ms: number) => new Date(created.getTime() + ms);
const mark = (state: string, cause?: string) => ({
  receiver: { state, attempt: 1, at: created.toISOString(), ...(cause ? { cause } : {}) },
});

describe('what the room agent is told of a message the tree does not hold yet', () => {
  it('reads "being placed" with the seconds waited while the receiver is still working', () => {
    for (const state of ['queued', 'pending', 'receiving']) {
      const read = receiverReadOf(mark(state), created, later(RECEIVER_HOLD_MS + 2_000));
      expect(read, state).toEqual({
        receiverPlacing: { seconds: 47, says: expect.stringContaining('being placed') },
      });
    }
  });

  it('keeps "being placed" on a retry that carries the last attempt’s cause: only a failed mark is unplaced', () => {
    const read = receiverReadOf(
      mark('pending', 'the receiver turn ended failed'),
      created,
      later(100_000),
    );
    expect(read).not.toHaveProperty('receiverFailed');
    expect(read).toHaveProperty('receiverPlacing');
  });

  it('reads unplaced, with the cause, once the receiver failed', () => {
    expect(
      receiverReadOf(
        mark('failed', 'no receiver turn ended within 3 min'),
        created,
        later(181_000),
      ),
    ).toEqual({
      receiverFailed: 'no receiver turn ended within 3 min',
    });
  });

  it('says neither where no receiver ever marked the message', () => {
    expect(receiverReadOf(null, created, later(1_000))).toBeNull();
    expect(receiverReadOf(mark('placed'), created, later(1_000))).toBeNull();
  });
});
