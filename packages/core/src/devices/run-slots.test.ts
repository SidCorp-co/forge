import { describe, expect, it } from 'vitest';
import {
  allotSlots,
  builderLimitRefusal,
  ceilingOf,
  LENT_RUN_CEILING,
  lendFor,
  lendIdleSlots,
  type ProjectNow,
  roomToLend,
  type ShareNow,
  type SlotDemand,
  slotsFor,
  wantsOf,
} from './run-slots.js';

const p = (projectId: string, wants: number, urgent = false): SlotDemand => ({
  projectId,
  wants,
  urgent,
});
const asObject = (m: Map<string, number>) => Object.fromEntries(m);

describe('slotsFor', () => {
  it('gives a lone project with work every slot it can use, and no more', () => {
    expect(asObject(slotsFor([p('a', 3)], 6))).toEqual({ a: 3 });
    expect(asObject(slotsFor([p('a', 9)], 6))).toEqual({ a: 6 });
  });

  it('holds a project with no work at 0 and one with work at 1 at least', () => {
    expect(asObject(slotsFor([p('a', 0), p('b', 1)], 4))).toEqual({ a: 0, b: 1 });
    expect(asObject(slotsFor([p('a', 5), p('b', 5)], 2))).toEqual({ a: 1, b: 1 });
  });

  it('grows the box to the floor count when projects with work outnumber it', () => {
    const slots = slotsFor([p('a', 2), p('b', 1), p('c', 4, true)], 2);
    expect(asObject(slots)).toEqual({ a: 1, b: 1, c: 1 });
    expect(asObject(slotsFor([p('a', 1)], 0))).toEqual({ a: 1 });
  });

  it('shares the free slots one at a time, round-robin, to projects that can use them', () => {
    expect(asObject(slotsFor([p('a', 5), p('b', 5)], 6))).toEqual({ a: 3, b: 3 });
    expect(asObject(slotsFor([p('a', 5), p('b', 5)], 5))).toEqual({ a: 3, b: 2 });
    // what a project cannot use goes to the one that can
    expect(asObject(slotsFor([p('a', 1), p('b', 9)], 6))).toEqual({ a: 1, b: 5 });
  });

  it('serves every urgent project before a normal one takes a free slot', () => {
    expect(asObject(slotsFor([p('a', 5), p('b', 3, true)], 5))).toEqual({ a: 2, b: 3 });
    expect(asObject(slotsFor([p('a', 5), p('b', 9, true)], 5))).toEqual({ a: 1, b: 4 });
  });

  it('gives a busy project idle slots and takes them back for a project that gets work', () => {
    const idle = slotsFor([p('a', 6), p('b', 0)], 6);
    expect(asObject(idle)).toEqual({ a: 6, b: 0 });
    // b gets work: it holds its floor at once, and a is held to its share (its live runs go on)
    const busy = slotsFor([p('a', 6), p('b', 2)], 6);
    expect(asObject(busy)).toEqual({ a: 4, b: 2 });
  });

  it('refuses a count that is not a whole number, and a project listed twice', () => {
    expect(() => slotsFor([p('a', 1)], -1)).toThrow(/capacity must be a whole number/);
    expect(() => slotsFor([p('a', 1.5)], 2)).toThrow(/wants of a/);
    expect(() => slotsFor([p('a', 1), p('a', 2)], 2)).toThrow(/listed twice/);
  });
});

// ISS-1420: one run past the slots for a critical or high declaration, within the token-budget count
describe('lendFor', () => {
  const room = {
    memory: { availableMb: 9000, reserveMb: 1000 },
    cpu: { pressureSomeAvg10: 4, ceiling: 40 },
  };
  const health = {
    ...room,
    disk: { freeMb: 9000, reserveMb: 1000 },
    kvm: true,
    modes: [],
    held: [],
  };
  const ask = (inUse: number, slots: number, priority = 'critical') => ({
    slots,
    inUse,
    issues: [{ key: 'ISS-9', priority }],
    room: roomToLend(health),
  });

  it('never lends past the most runs urgent work takes, nor for normal work', () => {
    expect(lendFor(ask(LENT_RUN_CEILING - 1, LENT_RUN_CEILING - 1)).lent).toBe(true);
    const capped = lendFor(ask(LENT_RUN_CEILING, LENT_RUN_CEILING));
    expect(capped).toEqual({
      lent: false,
      why: expect.stringContaining('is the most urgent work takes'),
    });
    expect(lendFor(ask(1, 1, 'medium')).why).toContain(
      'none of the declared issues is critical or high',
    );
  });
});

// ISS-1552: a slot a project's share holds but its runs do not use is lent to a project with more work
describe('lendIdleSlots', () => {
  const share = (projectId: string, slots: number, inUse: number, wants: number, extra = {}) => ({
    projectId,
    slots,
    inUse,
    wants,
    urgent: false,
    owed: false,
    ...extra,
  });
  const lentTo = (shares: ShareNow[], capacity: number) =>
    Object.fromEntries(lendIdleSlots(shares, capacity));

  it('lends the idle projects slots to the one busy project, up to the box capacity', () => {
    // the 2026-12-03 box: capacity 14, forge holds 2 and runs 3 with 23 waiting, the rest use little
    const box = [
      share('forge', 2, 2, 26),
      share('gwork', 2, 1, 2),
      share('orvio', 2, 1, 2),
      share('sidpeak', 2, 0, 1),
      share('sid-growth', 1, 1, 1),
    ];
    // free = 14 - 5 open = 9, all of it lent to the only project with more work than slots
    expect(lentTo(box, 14)).toMatchObject({ forge: 9, gwork: 0, orvio: 0, sidpeak: 0 });
    // the cap is the box: a small box lends what is free and no more
    expect(lentTo(box, 7)).toMatchObject({ forge: 2 });
    expect(lentTo(box, 5)).toMatchObject({ forge: 0 });
  });

  it('serves the urgent project first, then round-robin', () => {
    const box = [share('a', 1, 1, 9), share('b', 1, 1, 9, { urgent: true }), share('c', 1, 1, 9)];
    expect(lentTo(box, 5)).toEqual({ a: 0, b: 2, c: 0 });
    expect(lentTo([share('a', 1, 1, 9), share('c', 1, 1, 9)], 5)).toEqual({ a: 2, c: 1 });
  });

  it('holds out of the lend what a project waiting for its next free run is owed', () => {
    const box = [share('a', 1, 1, 9), share('b', 3, 1, 3, { owed: true })];
    // free = 6 - 2 open - 2 owed to b = 2
    expect(lentTo(box, 6)).toEqual({ a: 2, b: 0 });
    expect(lentTo([share('a', 1, 1, 9), share('b', 3, 1, 3)], 6)).toEqual({ a: 4, b: 0 });
  });

  it('lends nothing on a box with no declared capacity or no free slot', () => {
    expect(lentTo([share('a', 1, 1, 9)], 0)).toEqual({ a: 0 });
    expect(lentTo([share('a', 2, 2, 9), share('b', 2, 2, 9)], 4)).toEqual({ a: 0, b: 0 });
  });
});

// ISS-1662: the project's own builder limit names its setting and holds by the cap and the mode
describe('builderLimitRefusal', () => {
  const critical = [{ key: 'ISS-1', priority: 'critical' }];
  const medium = [{ key: 'ISS-2', priority: 'medium' }];

  it('refuses a builder over the cap, naming the setting, and admits one under it', () => {
    const limit = { max: 1, urgentOnly: false };
    expect(builderLimitRefusal(limit, { runs: 1, issues: critical })).toContain(
      'delivery.builders.max',
    );
    expect(builderLimitRefusal(limit, { runs: 0, issues: medium })).toBeNull();
  });

  it('refuses a medium, low or unprioritised declaration under the mode, naming the setting', () => {
    const limit = { max: null, urgentOnly: true };
    for (const priority of ['medium', 'low', null]) {
      expect(
        builderLimitRefusal(limit, { runs: 0, issues: [{ key: 'ISS-3', priority }] }),
      ).toContain('delivery.builders.urgentOnly');
    }
    expect(builderLimitRefusal(limit, { runs: 0, issues: [] })).toContain('names no issue');
    expect(builderLimitRefusal(limit, { runs: 3, issues: critical })).toBeNull();
  });
});

// ISS-1982: a builder-capped project is lent no slot its limit will not let it use
describe('wantsOf with lendIdleSlots', () => {
  const want = (over: Partial<Parameters<typeof wantsOf>[0]>) =>
    wantsOf({
      runs: 0,
      readyBuilders: 0,
      readySteward: 0,
      builderRuns: 0,
      builderMax: null,
      ...over,
    });
  // forge's ready work is urgent, so the urgent tier is served first
  const box = (forge: number, agenfold: number) => [
    { projectId: 'agenfold', slots: 1, inUse: 1, wants: agenfold, urgent: false, owed: false },
    { projectId: 'forge', slots: 3, inUse: 3, wants: forge, urgent: true, owed: false },
  ];

  it('lends the second project a slot where the first is capped at its builder limit', () => {
    const forge = want({ runs: 3, readyBuilders: 20, builderRuns: 3, builderMax: 3 });
    const agenfold = want({ runs: 1, readyBuilders: 1, builderRuns: 1, builderMax: 3 });
    expect(forge).toBe(3);
    const lent = Object.fromEntries(lendIdleSlots(box(forge, agenfold), 14));
    expect(lent).toEqual({ agenfold: 1, forge: 0 });
    // before the fix forge wanted 23 and took every free slot, agenfold none
    expect(Object.fromEntries(lendIdleSlots(box(23, 2), 14))).toEqual({ agenfold: 0, forge: 10 });
  });

  it('still counts waiting steward and judge runs past the limit', () => {
    expect(
      want({ runs: 3, readyBuilders: 20, readySteward: 2, builderRuns: 3, builderMax: 3 }),
    ).toBe(5);
    expect(want({ runs: 1, readyBuilders: 20, builderRuns: 1, builderMax: 3 })).toBe(3);
    expect(want({ runs: 1, readyBuilders: 20 })).toBe(21);
  });
});

describe('ceilingOf', () => {
  const now = (projectId: string, inUse: number, wants: number, extra = {}): ProjectNow => ({
    projectId,
    inUse,
    wants,
    urgent: false,
    owed: false,
    ...extra,
  });
  const admits = (box: ProjectNow[], capacity: number, id: string) => {
    const held = ceilingOf(box, capacity, id);
    return (box.find((p) => p.projectId === id)?.inUse ?? 0) < held.share + held.lent;
  };

  it('admits the next run exactly where the rule asked with that run would', () => {
    const differ: unknown[] = [];
    const states = [0, 1, 2, 3].flatMap((inUse) =>
      [0, 1, 4].flatMap((more) =>
        [false, true].map((owed) => ({ inUse, wants: inUse + more, owed })),
      ),
    );
    for (const capacity of [0, 1, 2, 4, 7]) {
      for (const a of states) {
        for (const b of states) {
          const box = [
            now('a', a.inUse, a.wants, { owed: a.owed }),
            now('b', b.inUse, b.wants, { owed: b.owed, urgent: b.owed }),
          ];
          const asked = box.map((p) =>
            p.projectId === 'a' ? { ...p, wants: Math.max(p.wants, p.inUse + 1) } : p,
          );
          const held = allotSlots(asked, capacity).get('a') ?? { share: 0, lent: 0 };
          const byRule = a.inUse < held.share + held.lent;
          if (byRule !== admits(box, capacity, 'a')) differ.push({ capacity, a, b, byRule });
        }
      }
    }
    expect(differ).toEqual([]);
  });

  it('gives a project its own share on a box others fill, and nothing past it', () => {
    expect(admits([now('a', 0, 0), now('b', 4, 9)], 4, 'a')).toBe(true);
    expect(admits([now('a', 1, 1), now('b', 3, 9)], 4, 'a')).toBe(true);
    expect(admits([now('a', 2, 2), now('b', 2, 9)], 4, 'a')).toBe(false);
  });
});
