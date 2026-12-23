import { describe, expect, it } from 'vitest';
import { oneAtATime } from './one-at-a-time.js';

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('hand-overs of one room', () => {
  it('never overlap, run in the order they came, and one that throws holds up none after it', async () => {
    const log: string[] = [];
    const step = (name: string, ms: number, fails = false) =>
      oneAtATime('room', async () => {
        log.push(`${name} in`);
        await later(ms);
        log.push(`${name} out`);
        if (fails) throw new Error(name);
        return name;
      });
    const out = await Promise.allSettled([step('a', 20), step('b', 5, true), step('c', 1)]);
    expect(log).toEqual(['a in', 'a out', 'b in', 'b out', 'c in', 'c out']);
    expect(out.map((o) => o.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });

  it('of two rooms do not wait on each other', async () => {
    const log: string[] = [];
    await Promise.all([
      oneAtATime('one', async () => {
        await later(20);
        log.push('one');
      }),
      oneAtATime('two', async () => {
        log.push('two');
      }),
    ]);
    expect(log).toEqual(['two', 'one']);
  });
});
