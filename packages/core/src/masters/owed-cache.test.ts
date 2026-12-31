import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwedCacheDeps } from './owed-cache.js';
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

const {
  OWED_BUDGET_MS,
  OWED_FRESH_MS,
  OWED_STALE_MS,
  PENDING_DIGEST,
  owedWriteLanded,
  readMasterWorkForVerdict,
  readOwedKept,
  resetOwedCache,
} = await import('./owed-cache.js');

const composed = (n: number): OwedComposed =>
  ({
    admissibleNow: new Array(n).fill({}),
    owedNow: {},
    mode: 'direct',
    slots: { held: 2, inUse: 0 },
    waits: [],
  }) as never;

const current = { openBuilderRuns: vi.fn(async () => []), slots: vi.fn() };

describe('the verdict does not wait for the owed composer (ISS-2207 c8)', () => {
  beforeEach(resetOwedCache);

  it('answers the pending line within the budget while 300 admissible and 300 owed are still composing', async () => {
    const compose = vi.fn(() => new Promise<OwedComposed>(() => {}));
    const t0 = Date.now();
    const read = await readMasterWorkForVerdict('d', 'p', null, false, {
      compose,
      now: Date.now,
      budgetMs: 20,
      ...current,
    });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(read.work.digest).toBe(PENDING_DIGEST);
    expect(read.work.owed).toBeGreaterThan(0);
    expect(read.work.owedLine).toContain('projects/p/masters/owed');
    expect(compose).toHaveBeenCalledTimes(1);
  });

  it("waits on a composition under 1 s with the route's budget, with nothing kept and after a decision outdates the keep (ISS-2304 c3)", async () => {
    vi.useFakeTimers();
    try {
      let clock = 1_000;
      let decided = false;
      const compose = vi.fn(() => new Promise<OwedComposed>(() => {}));
      const deps = {
        compose,
        now: () => clock,
        budgetMs: OWED_BUDGET_MS,
        decidedBetween: async () => decided,
        ...current,
      };
      const answeredWithin = async (ms: number) => {
        let digest: string | undefined;
        void readMasterWorkForVerdict('d', 'p', null, false, deps).then((r) => {
          digest = r.work.digest;
        });
        await vi.advanceTimersByTimeAsync(ms);
        return digest;
      };
      expect(await answeredWithin(700)).toBe(PENDING_DIGEST);
      resetOwedCache();
      compose.mockResolvedValueOnce(composed(0) as never);
      await readMasterWorkForVerdict('d', 'p', null, false, deps);
      decided = true;
      clock += OWED_FRESH_MS * 3;
      expect(await answeredWithin(700)).toBe(PENDING_DIGEST);
    } finally {
      vi.useRealTimers();
    }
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
    const deps = { compose, now: () => clock, budgetMs: 50, ...current };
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
    const deps = { compose, now: () => 5, budgetMs: 50, ...current };
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(compose).toHaveBeenCalledTimes(1);
  });

  it('drops a builder run that finished since the keep was composed, and reads a full slot count again', async () => {
    const run = { id: 'run-1', ecosystem: 'e' };
    const kept = {
      ...composed(1),
      owedNow: { builderRuns: [run] },
      slots: { held: 2, inUse: 2 },
      waits: [{ on: 'run-1', act: 'work the builder run' }],
    } as never;
    const seen: OwedComposed[] = [];
    const { workOf } = await import('./owed-compose.js');
    vi.mocked(workOf).mockImplementation(async (c) => {
      seen.push(c);
      return { work: {}, waits: c.waits } as never;
    });
    let open = ['run-1'];
    const deps = {
      compose: vi.fn().mockResolvedValue(kept),
      now: () => 5,
      budgetMs: 50,
      openBuilderRuns: async () => open,
      slots: async () => ({ held: 2, inUse: 1 }),
    };
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(seen.at(-1)?.owedNow.builderRuns).toEqual([run]);
    open = [];
    const after = await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(seen.at(-1)?.owedNow.builderRuns).toEqual([]);
    expect(seen.at(-1)?.slots).toEqual({ held: 2, inUse: 1 });
    expect(after.waits).toEqual([]);
  });
});

// ISS-2283 c113 (FB-1660): the nudge was served from a reading composed before the master's decision,
// up to 15 minutes old, so it named the requirement the decision held. Planted red: the keep was served.
describe('a decision written after the keep and over 30 s before the nudge is read in it (c113)', () => {
  beforeEach(async () => {
    resetOwedCache();
    const { workOf } = await import('./owed-compose.js');
    vi.mocked(workOf).mockImplementation(
      async (c) => ({ work: { admissible: c.admissibleNow.length } }) as never,
    );
  });

  it('composes again rather than serve the keep, and serves the keep when no decision came', async () => {
    let clock = 1_000;
    let next = 5;
    const compose = vi.fn(async () => composed(next));
    const decidedAt = { at: Number.POSITIVE_INFINITY };
    const decidedBetween = vi.fn(
      async (_p: string, since: Date, until: Date) =>
        decidedAt.at > since.getTime() && decidedAt.at <= until.getTime(),
    );
    const deps = { compose, now: () => clock, budgetMs: 50, decidedBetween, ...current };
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(5);
    clock += 60_000;
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(5);
    await new Promise((r) => setTimeout(r, 5));
    decidedAt.at = clock + 1_000;
    next = 4;
    clock += 120_000;
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(4);
  });

  it('asks nothing while the keep is younger than 30 s', async () => {
    const decidedBetween = vi.fn(async () => true);
    const compose = vi.fn().mockResolvedValue(composed(2));
    const deps = { compose, now: () => 5_000, budgetMs: 50, decidedBetween, ...current };
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(decidedBetween).not.toHaveBeenCalled();
    expect(compose).toHaveBeenCalledTimes(1);
  });
});

// ISS-2283 c107 (FB-1627): the SidSSO master started 08:58:04Z was handed the 08:53:04Z request as owed,
// answered and settled at 08:55:33Z. Planted red: the keep was served as it was, the settled message in it.
describe('a room act more than 30 s before the verdict reads the rooms again over the keep (c107)', () => {
  beforeEach(async () => {
    resetOwedCache();
    const { workOf } = await import('./owed-compose.js');
    vi.mocked(workOf).mockImplementation(
      async (c) => ({ work: { admissible: c.admissibleNow.length } }) as never,
    );
  });

  const setup = () => {
    const clock = { t: 1_000 };
    const settledAt = { at: Number.POSITIVE_INFINITY };
    const roomWrittenBetween = vi.fn(
      async (_p: string, since: Date, until: Date) =>
        settledAt.at > since.getTime() && settledAt.at <= until.getTime(),
    );
    const recomposeRooms = vi.fn(async () => composed(0));
    const deps = {
      compose: vi.fn(async () => composed(settledAt.at <= clock.t ? 0 : 1)),
      now: () => clock.t,
      budgetMs: 50,
      roomWrittenBetween,
      recomposeRooms,
      ...current,
    };
    return { clock, settledAt, deps };
  };

  it('a settle 25 s after the reading, the master started 2 to 3 minutes later, is not handed as owed', async () => {
    const { clock, settledAt, deps } = setup();
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(1);
    settledAt.at = clock.t + 25_000;
    clock.t += 150_000;
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(0);
    expect(deps.recomposeRooms).toHaveBeenCalledTimes(1);
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(0);
    expect(deps.recomposeRooms).toHaveBeenCalledTimes(1);
  });

  it('serves the keep with no room act, or one inside the last 30 s', async () => {
    const { clock, settledAt, deps } = setup();
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    clock.t += 60_000;
    settledAt.at = clock.t - 10_000;
    expect((await readMasterWorkForVerdict('d', 'p', null, false, deps)).work.admissible).toBe(1);
    expect(deps.recomposeRooms).not.toHaveBeenCalled();
  });
});

describe('the owed read answers from the keep under the verdict rule, with no lag (ISS-2304 r13)', () => {
  beforeEach(resetOwedCache);

  const deps = (over: Partial<Parameters<typeof readOwedKept>[3]> & { clock: { t: number } }) => ({
    compose: vi.fn(async () => composed(1)),
    now: () => over.clock.t,
    budgetMs: 50,
    writtenBetween: vi.fn(async () => false),
    ...current,
    ...over,
  });

  it('a second read within the fresh window composes nothing and names when the answer was composed', async () => {
    const clock = { t: 10_000 };
    const d = deps({ clock });
    await readOwedKept('d', 'p', undefined, d);
    clock.t += OWED_FRESH_MS - 1;
    const again = await readOwedKept('d', 'p', undefined, d);
    expect(d.compose).toHaveBeenCalledTimes(1);
    expect(again.composedAt.getTime()).toBe(10_000);
  });

  it('answers a stale keep at once and composes it again once behind the answer', async () => {
    const clock = { t: 10_000 };
    let land: (c: OwedComposed) => void = () => {};
    const compose = vi
      .fn()
      .mockResolvedValueOnce(composed(7))
      .mockImplementationOnce(() => new Promise<OwedComposed>((r) => (land = r)));
    const d = deps({ clock, compose });
    await readOwedKept('d', 'p', undefined, d);
    clock.t += OWED_FRESH_MS + 1;
    const a = await readOwedKept('d', 'p', undefined, d);
    const b = await readOwedKept('d', 'p', undefined, d);
    expect(a.composed.admissibleNow).toHaveLength(7);
    expect(b.composedAt.getTime()).toBe(10_000);
    expect(compose).toHaveBeenCalledTimes(2);
    land(composed(8));
    await new Promise((r) => setTimeout(r, 5));
    expect((await readOwedKept('d', 'p', undefined, d)).composed.admissibleNow).toHaveLength(8);
  });

  it('does not answer from a composition begun before a write, joined while it was running', async () => {
    const clock = { t: 10_000 };
    let land: (c: OwedComposed) => void = () => {};
    const compose = vi
      .fn()
      .mockImplementationOnce(() => new Promise<OwedComposed>((r) => (land = r)))
      .mockResolvedValueOnce(composed(9));
    const writtenBetween = vi.fn(async () => true);
    const d = deps({ clock, compose, writtenBetween });
    void readMasterWorkForVerdict('d', 'p', null, false, d);
    await new Promise((r) => setTimeout(r, 0));
    clock.t += 2_000;
    const read = readOwedKept('d', 'p', undefined, d);
    await new Promise((r) => setTimeout(r, 0));
    land(composed(3));
    expect((await read).composed.admissibleNow).toHaveLength(9);
    expect(compose).toHaveBeenCalledTimes(2);
  });

  it('composes afresh at once rather than wait out a composition begun before a write, and keeps the newer (c2)', async () => {
    const clock = { t: 10_000 };
    let land: (c: OwedComposed) => void = () => {};
    const compose = vi
      .fn()
      .mockImplementationOnce(() => new Promise<OwedComposed>((r) => (land = r)))
      .mockResolvedValueOnce(composed(9));
    const wroteAt = 11_000;
    const writtenBetween = vi.fn(
      async (_p: string, since: Date, until: Date) =>
        wroteAt > since.getTime() && wroteAt <= until.getTime(),
    );
    const d = deps({ clock, compose, writtenBetween });
    void readMasterWorkForVerdict('d', 'p', null, false, d);
    await new Promise((r) => setTimeout(r, 0));
    clock.t += 2_000;
    const read = await readOwedKept('d', 'p', undefined, d);
    expect(read.composed.admissibleNow).toHaveLength(9);
    land(composed(3));
    await new Promise((r) => setTimeout(r, 0));
    clock.t += 1_000;
    const after = await readOwedKept('d', 'p', undefined, d);
    expect(after.composed.admissibleNow).toHaveLength(9);
    expect(compose).toHaveBeenCalledTimes(2);
  });
});

// ISS-2343 (FB-1725): a sweep past the keep's 15 minutes whose composer missed the budget answered pending, and pending placed a held board's master.
describe('a keep past its window answers a composer that missed the budget (ISS-2343)', () => {
  beforeEach(async () => {
    resetOwedCache();
    const { workOf } = await import('./owed-compose.js');
    vi.mocked(workOf).mockImplementation(
      async (c) => ({ work: { admissible: c.admissibleNow.length, digest: 'real' } }) as never,
    );
  });

  it('serves the old keep where no decision came since, and pending where one did', async () => {
    let clock = 1_000;
    let decided = false;
    const compose = vi
      .fn()
      .mockResolvedValueOnce(composed(0))
      .mockImplementation(() => new Promise<OwedComposed>(() => {}));
    const decidedBetween = vi.fn(async () => decided);
    const deps = { compose, now: () => clock, budgetMs: 20, decidedBetween, ...current };
    await readMasterWorkForVerdict('d', 'p', null, false, deps);
    clock += OWED_STALE_MS + 90_000;
    const old = await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(old.work).toMatchObject({ admissible: 0, digest: 'real' });
    decided = true;
    const after = await readMasterWorkForVerdict('d', 'p', null, false, deps);
    expect(after.work.digest).toBe(PENDING_DIGEST);
  });
});

describe('a counted write starts the recompose, not the next read (ISS-2304 r14)', () => {
  beforeEach(resetOwedCache);

  const settled = () => new Promise((r) => setTimeout(r, 40));
  const world = (compose: OwedCacheDeps['compose']) => {
    const clock = { t: 10_000, wroteAt: Number.POSITIVE_INFINITY };
    const writtenBetween = vi.fn(
      async (_p: string, since: Date, until: Date) =>
        clock.wroteAt > since.getTime() && clock.wroteAt <= until.getTime(),
    );
    const d = {
      compose,
      now: () => clock.t,
      budgetMs: 50,
      writtenBetween,
      settleMs: 5,
      ...current,
    };
    const write = () => {
      clock.t += 1_000;
      clock.wroteAt = clock.t;
      clock.t += 1;
      owedWriteLanded(d);
    };
    return { clock, d, write };
  };

  it('composes once behind a burst of writes with no read, and the read after it composes nothing', async () => {
    const compose = vi
      .fn<OwedCacheDeps['compose']>()
      .mockResolvedValueOnce(composed(1))
      .mockResolvedValueOnce(composed(2));
    const { clock, d, write } = world(compose);
    await readOwedKept('d', 'p', undefined, d);
    write();
    for (let i = 0; i < 4; i++) owedWriteLanded(d);
    await settled();
    expect(compose).toHaveBeenCalledTimes(2);
    clock.t += 1_000;
    const after = await readOwedKept('d', 'p', undefined, d);
    expect(compose).toHaveBeenCalledTimes(2);
    expect(after.composed.admissibleNow).toHaveLength(2);
    expect(after.composedAt.getTime()).toBeGreaterThan(clock.wroteAt);
  });

  it('a read during the write-started recompose answers the previous composition at once, the read after it the newer (r19)', async () => {
    let land: (c: OwedComposed) => void = () => {};
    const compose = vi
      .fn<OwedCacheDeps['compose']>()
      .mockResolvedValueOnce(composed(1))
      .mockImplementationOnce(() => new Promise<OwedComposed>((r) => (land = r)));
    const { clock, d, write } = world(compose);
    await readOwedKept('d', 'p', undefined, d);
    write();
    await settled();
    expect(compose).toHaveBeenCalledTimes(2);
    clock.t += 500;
    expect((await readOwedKept('d', 'p', undefined, d)).composed.admissibleNow).toHaveLength(1);
    land(composed(6));
    await settled();
    expect((await readOwedKept('d', 'p', undefined, d)).composed.admissibleNow).toHaveLength(6);
    expect(compose).toHaveBeenCalledTimes(2);
  });

  it('composes behind for one box at a time, and a reader of a box still waiting its turn starts it at once (c2)', async () => {
    const lands = new Map<string, (c: OwedComposed) => void>();
    let busy = 0;
    let most = 0;
    const started: string[] = [];
    const compose = vi.fn<OwedCacheDeps['compose']>(async (deviceId) => {
      if (!lands.has(deviceId)) return composed(1);
      busy += 1;
      most = Math.max(most, busy);
      started.push(deviceId);
      return new Promise<OwedComposed>((r) =>
        lands.set(deviceId, (c) => {
          busy -= 1;
          r(c);
        }),
      );
    });
    const { clock, d, write } = world(compose);
    const boxes = ['a', 'b', 'c'];
    for (const b of boxes) await readOwedKept(b, 'p', undefined, d);
    for (const b of boxes) lands.set(b, () => {});
    write();
    await settled();
    expect(started).toEqual(['a']);
    clock.t += 100;
    const read = await readOwedKept('c', 'p', undefined, d);
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual(['a', 'c']);
    expect(read.composed.admissibleNow).toHaveLength(1);
    lands.get('c')?.(composed(7));
    await settled();
    expect((await readOwedKept('c', 'p', undefined, d)).composed.admissibleNow).toHaveLength(7);
    lands.get('a')?.(composed(2));
    await settled();
    expect(started).toEqual(['a', 'c', 'b']);
    lands.get('b')?.(composed(2));
    await settled();
    expect(most).toBe(2);
    expect(compose).toHaveBeenCalledTimes(6);
  });

  it('composes nothing behind a write for a composition no reader asked for within the stale window', async () => {
    const compose = vi.fn(async () => composed(1));
    const { clock, d, write } = world(compose);
    await readOwedKept('d', 'p', undefined, d);
    clock.t += OWED_STALE_MS;
    write();
    await settled();
    expect(compose).toHaveBeenCalledTimes(1);
  });
});
