// The owed read after a write answers the previous keep at once while one composition runs (ISS-2304 r19); after a room write, the keep with its room parts read again (r21).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwedComposed } from './owed-compose.js';

vi.mock('./owed-compose.js', () => ({
  BUILDER_RUN_ACT: 'work the builder run',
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

const { OWED_STALE_MS, readOwedKept, resetOwedCache } = await import('./owed-cache.js');

const composed = (n: number): OwedComposed =>
  ({
    admissibleNow: new Array(n).fill({}),
    owedNow: {},
    mode: 'direct',
    slots: { held: 2, inUse: 0 },
    waits: [],
  }) as never;

const current = { openBuilderRuns: vi.fn(async () => []), slots: vi.fn() };

describe('the owed read answers the previous keep while one composition runs, its room parts read again after a room write (ISS-2304 r19, r21)', () => {
  beforeEach(resetOwedCache);

  const deps = (over: Partial<Parameters<typeof readOwedKept>[3]> & { clock: { t: number } }) => ({
    compose: vi.fn(async () => composed(1)),
    now: () => over.clock.t,
    budgetMs: 50,
    writtenBetween: vi.fn(async () => false),
    ...current,
    ...over,
  });

  const wroteAfter = (wrote: { at: number }) =>
    vi.fn(
      async (_p: string, since: Date, until: Date) =>
        wrote.at > since.getTime() && wrote.at <= until.getTime(),
    );

  it('answers the previous composition at once after a write, composing once behind it, and the next read the fresh one (r19)', async () => {
    const clock = { t: 10_000 };
    const wrote = { at: Number.POSITIVE_INFINITY };
    let land: (c: OwedComposed) => void = () => {};
    const compose = vi
      .fn()
      .mockResolvedValueOnce(composed(4))
      .mockImplementationOnce(() => new Promise<OwedComposed>((r) => (land = r)));
    const d = deps({
      clock,
      compose,
      writtenBetween: wroteAfter(wrote),
      roomWrittenBetween: vi.fn(async () => false),
    });
    await readOwedKept('d', 'p', undefined, d);
    clock.t += 1_000;
    wrote.at = clock.t;
    clock.t += 1;
    const after = await readOwedKept('d', 'p', undefined, d);
    expect(after.composed.admissibleNow).toHaveLength(4);
    expect(after.composedAt.getTime()).toBe(10_000);
    const meanwhile = await readOwedKept('d', 'p', undefined, d);
    expect(meanwhile.composedAt.getTime()).toBe(10_000);
    expect(compose).toHaveBeenCalledTimes(2);
    land(composed(5));
    await new Promise((r) => setTimeout(r, 5));
    const next = await readOwedKept('d', 'p', undefined, d);
    expect(next.composed.admissibleNow).toHaveLength(5);
    expect(next.composedAt.getTime()).toBe(clock.t);
    expect(compose).toHaveBeenCalledTimes(2);
  });

  it('waits for the fresh composition when a room line, post or ask came since the keep: a message just answered is never owed again (r19)', async () => {
    for (const room of ['written', 'asked'] as const) {
      resetOwedCache();
      const clock = { t: 10_000 };
      const wrote = { at: Number.POSITIVE_INFINITY };
      const compose = vi.fn().mockResolvedValueOnce(composed(4)).mockResolvedValueOnce(composed(3));
      const d = deps({
        clock,
        compose,
        writtenBetween: wroteAfter(wrote),
        roomWrittenBetween: room === 'written' ? wroteAfter(wrote) : vi.fn(async () => false),
        askedSince: vi.fn(
          async (_p: string, since: Date) => room === 'asked' && wrote.at > since.getTime(),
        ),
      });
      await readOwedKept('d', 'p', undefined, d);
      clock.t += 1_000;
      wrote.at = clock.t;
      clock.t += 1;
      const after = await readOwedKept('d', 'p', undefined, d);
      expect(after.composed.admissibleNow, room).toHaveLength(3);
      expect(after.composedAt.getTime(), room).toBe(clock.t);
    }
  });

  it('after a room line or ask answers the keep with its room parts read again, once, the whole composed behind (r21)', async () => {
    for (const room of ['written', 'asked'] as const) {
      resetOwedCache();
      const clock = { t: 10_000 };
      const wrote = { at: Number.POSITIVE_INFINITY };
      let land: (c: OwedComposed) => void = () => {};
      const compose = vi
        .fn()
        .mockResolvedValueOnce(composed(4))
        .mockImplementationOnce(() => new Promise<OwedComposed>((r) => (land = r)));
      const recomposeRooms = vi.fn(async () => composed(2));
      const d = deps({
        clock,
        compose,
        recomposeRooms,
        writtenBetween: wroteAfter(wrote),
        roomWrittenBetween: room === 'written' ? wroteAfter(wrote) : vi.fn(async () => false),
        askedSince: vi.fn(
          async (_p: string, since: Date) => room === 'asked' && wrote.at > since.getTime(),
        ),
      });
      await readOwedKept('d', 'p', undefined, d);
      clock.t += 1_000;
      wrote.at = clock.t;
      clock.t += 1;
      const after = await readOwedKept('d', 'p', undefined, d);
      expect(after.composed.admissibleNow, room).toHaveLength(2);
      expect(after.composedAt.getTime(), room).toBe(10_000);
      clock.t += 1;
      const again = await readOwedKept('d', 'p', undefined, d);
      expect(again.composed.admissibleNow, room).toHaveLength(2);
      expect(recomposeRooms, room).toHaveBeenCalledTimes(1);
      await new Promise((r) => setTimeout(r, 5));
      expect(compose, room).toHaveBeenCalledTimes(2);
      land(composed(5));
      await new Promise((r) => setTimeout(r, 5));
      const next = await readOwedKept('d', 'p', undefined, d);
      expect(next.composed.admissibleNow, room).toHaveLength(5);
    }
  });

  it('composes the whole in the read where the keep holds no parts to read again (r21)', async () => {
    const clock = { t: 10_000 };
    const wrote = { at: Number.POSITIVE_INFINITY };
    const compose = vi.fn().mockResolvedValueOnce(composed(4)).mockResolvedValueOnce(composed(3));
    const d = deps({
      clock,
      compose,
      recomposeRooms: vi.fn(async () => null),
      writtenBetween: wroteAfter(wrote),
      roomWrittenBetween: wroteAfter(wrote),
    });
    await readOwedKept('d', 'p', undefined, d);
    clock.t += 1_000;
    wrote.at = clock.t;
    clock.t += 1;
    const after = await readOwedKept('d', 'p', undefined, d);
    expect(after.composed.admissibleNow).toHaveLength(3);
    expect(after.composedAt.getTime()).toBe(clock.t);
  });

  it('waits for the fresh composition when the keep is past its stale window or the room read fails (r19)', async () => {
    for (const fault of ['old', 'failed'] as const) {
      resetOwedCache();
      const clock = { t: 10_000 };
      const wrote = { at: Number.POSITIVE_INFINITY };
      const compose = vi.fn().mockResolvedValueOnce(composed(4)).mockResolvedValueOnce(composed(3));
      const d = deps({
        clock,
        compose,
        writtenBetween: wroteAfter(wrote),
        roomWrittenBetween:
          fault === 'failed'
            ? vi.fn(async () => Promise.reject(new Error('down')))
            : vi.fn(async () => false),
      });
      await readOwedKept('d', 'p', undefined, d);
      clock.t += fault === 'old' ? OWED_STALE_MS + 1 : 1_000;
      wrote.at = clock.t;
      clock.t += 1;
      expect(
        (await readOwedKept('d', 'p', undefined, d)).composed.admissibleNow,
        fault,
      ).toHaveLength(3);
    }
  });
});
