import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwedComposed } from './owed-compose.js';

vi.mock('./owed-compose.js', () => ({
  composeOwed: vi.fn(),
  workOf: vi.fn(async (c: OwedComposed) => ({
    work: {
      admissible: c.admissibleNow.length,
      owed: 300,
      digest: 'real',
      nudge: '',
      owedLine: '',
    },
    waits: [],
    added: null,
    lines: [],
    listed: new Set(),
  })),
}));
vi.mock('../db/read-memo.js', () => ({ withReadMemo: (fn: () => unknown) => fn() }));

const { OWED_FRESH_MS, PENDING_DIGEST, readMasterWorkForVerdict, resetOwedCache } = await import(
  './owed-cache.js'
);

const composed = (n: number): OwedComposed =>
  ({
    admissibleNow: new Array(n).fill({}),
    owedNow: {},
    mode: 'direct',
    slots: {},
    waits: [],
  }) as never;

describe('the verdict does not wait for the owed composer (ISS-2207 c8)', () => {
  beforeEach(resetOwedCache);

  it('answers the pending line within the budget while 300 admissible and 300 owed are still composing', async () => {
    const compose = vi.fn(() => new Promise<OwedComposed>(() => {}));
    const t0 = Date.now();
    const read = await readMasterWorkForVerdict('d', 'p', null, false, {
      compose,
      now: Date.now,
      budgetMs: 20,
    });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(read.work.digest).toBe(PENDING_DIGEST);
    expect(read.work.owed).toBeGreaterThan(0);
    expect(read.work.owedLine).toContain('projects/p/masters/owed');
    expect(compose).toHaveBeenCalledTimes(1);
  });

  it('answers from the keep at once and composes once in the background when the keep is old', async () => {
    let clock = 1_000;
    let release: (c: OwedComposed) => void = () => {};
    const compose = vi
      .fn()
      .mockResolvedValueOnce(composed(30))
      .mockImplementationOnce(
        () =>
          new Promise<OwedComposed>((r) => {
            release = r;
          }),
      );
    const deps = { compose, now: () => clock, budgetMs: 50 };
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    clock += OWED_FRESH_MS + 1;
    const a = await readMasterWorkForVerdict('d', 'p', null, false, deps);
    const b = await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(a.work.admissible).toBe(30);
    expect(b.work.admissible).toBe(30);
    expect(compose).toHaveBeenCalledTimes(2);
    release(composed(31));
    await new Promise((r) => setTimeout(r, 5));
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(31);
  });

  it('a fresh keep composes nothing', async () => {
    const compose = vi.fn().mockResolvedValue(composed(1));
    const deps = { compose, now: () => 5, budgetMs: 50 };
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(compose).toHaveBeenCalledTimes(1);
  });
});
