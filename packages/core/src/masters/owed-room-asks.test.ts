import { describe, expect, it } from 'vitest';
import { HEARD_LISTED_MAX, roomAsksLine } from './owed-room-asks.js';
import type { RoomAskOwed } from './ports.js';

const heard = (n: number): RoomAskOwed[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    rid: 'r1',
    thread: `t${i}`,
    question: `question ${i}`,
    sinceMs: (i + 1) * 60_000,
    heard: { author: 'bob', messageId: `x${i}`, edit: false },
  }));

describe('the owed line of messages heard in a voiced room', () => {
  it('names the newest and counts the rest, so a backlog is no giant line', () => {
    const line = roomAsksLine(heard(159));
    expect(line).toContain('159 messages');
    expect(line).toContain(`and ${159 - HEARD_LISTED_MAX} older ones`);
    expect(line).toContain('m0 in thread');
    expect(line).not.toContain('m99 in thread');
    expect(line.length).toBeLessThan(10_000);
  });

  it('lists all of a short backlog', () => {
    const line = roomAsksLine(heard(3));
    expect(line).not.toContain('older');
    expect(line).toContain('m2 in thread');
  });

  it('names a due promise with how to close it, and counts it no room ask (ISS-1885)', () => {
    const line = roomAsksLine([
      {
        id: 'p1',
        rid: 'r1',
        thread: 't1',
        question: 'ask the mismatches',
        sinceMs: 5 * 3_600_000,
        promise: true,
      },
    ]);
    expect(line).toContain('you promised 1 thing');
    expect(line).toContain('p1 in thread t1 of room r1, 5 h past its time: "ask the mismatches"');
    expect(line).toContain('"closes":"<id>"');
    expect(line).not.toContain('asks you');
  });
});
