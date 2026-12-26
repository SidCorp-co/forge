// @direct-test-of packages/core/src/support/stall.ts
// @direct-test-of packages/core/src/support/keep-moving-title.ts
// @direct-test-of packages/core/src/support/owed-named.ts
// @direct-test-of packages/core/src/runners/ineligible.ts
// FB-924, FB-925 (ISS-1577 extra fix): a case left unanswered while the work itself moves is not a
// stall. Its first act is another nudge, which says into the same case and so repeats the loop.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: 'idle' as string,
  live: [] as unknown[],
  owed: 1,
  since: null as string | null,
  waits: [] as { on: string; act: string }[],
  cases: [{ id: 'c1', title: "Keep forge's work moving", why: 'waiting', sinceMs: 90 * 60_000 }],
  limitEnd: null as Date | null,
}));

vi.mock('../runners/index.js', () => ({ limitHoldsEveryBuilder: async () => h.limitEnd }));

vi.mock('../cases/index.js', async (orig) => ({
  ...(await orig<typeof import('../cases/index.js')>()),
  casesOwedMaster: async () => h.cases,
}));
vi.mock('../jobs/index.js', () => ({ listHeldJobs: async () => [] }));
vi.mock('../masters/index.js', () => ({
  readMasterStanding: async () => ({ state: h.state, since: h.since, lastPass: null }),
  readStandDown: async () => null,
  standDownSaid: () => '',
  readMasterOwedNow: async () => ({ work: { admissible: 0, owed: h.owed }, waits: h.waits }),
}));
vi.mock('./live-ports.js', () => ({
  supportLive: () => ({ listLiveRuns: async () => ({ items: h.live }) }),
}));

const { stallsOf } = await import('./stall.js');

const kinds = async () => (await stallsOf('p1')).map((s) => s.kind);

describe('a case unanswered is a stall only while the work does not move', () => {
  it('lists it while the driver is idle (the case is what stands)', async () => {
    h.state = 'idle';
    expect(await kinds()).toContain('case_unanswered');
  });

  it.each(['in_pass', 'busy', 'runs_out'])('lists none while the driver is %s', async (state) => {
    h.state = state;
    expect(await kinds()).not.toContain('case_unanswered');
  });

  it('lists none while a live run progresses, whatever the driver reads', async () => {
    h.state = 'idle';
    h.live = [{ stuck: { source: 'none' }, issue: null, job: null }];
    expect(await kinds()).not.toContain('case_unanswered');
    h.live = [];
  });
});

// ISS-1587 (FB-930): a keep-moving case outlives the work it nudged for; once the project owes nothing
// the case's subject is done and it is no stall, whatever the driver's state
describe('a keep-moving case whose work is done is no stall (ISS-1587)', () => {
  it('lists none while the project owes no work, though the case still waits on its driver', async () => {
    h.state = 'idle';
    h.owed = 0;
    expect(await kinds()).not.toContain('case_unanswered');
    h.owed = 1;
  });

  it('still lists a case of another title with no work owed (only the keep-moving case is read so)', async () => {
    h.state = 'idle';
    h.owed = 0;
    h.cases = [
      { id: 'c2', title: 'A question for the master', why: 'waiting', sinceMs: 90 * 60_000 },
    ];
    expect(await kinds()).toContain('case_unanswered');
    h.owed = 1;
    h.cases = [
      { id: 'c1', title: "Keep forge's work moving", why: 'waiting', sinceMs: 90 * 60_000 },
    ];
  });
});

// ISS-1590, ISS-1581 (ISS-1717 criterion 7): driver_idle counts exactly the acts `system` names. FB-932
// (agenfold): 21 owed, `owes.waits` empty, so the stall fired every half hour with nothing to nudge.
describe('driver_idle counts only the owed acts that have a name (ISS-1590)', () => {
  const idleSince = { state: 'idle' };
  beforeEach(() => {
    h.since = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  });
  afterEach(() => {
    h.since = null;
  });

  it('raises none while every owed act is unnamed (rule: driver-idle-counts-what-owes-names)', async () => {
    h.state = idleSince.state;
    h.owed = 21;
    h.waits = [];
    h.cases = [];
    expect(await kinds()).not.toContain('driver_idle');
  });

  it('raises it, naming how many, where an owed act has a name', async () => {
    h.state = idleSince.state;
    h.owed = 21;
    h.waits = [{ on: 'ISS-9', act: 'record the release' }];
    const stalls = await stallsOf('p1');
    expect(stalls.map((s) => s.kind)).toContain('driver_idle');
    expect(stalls.find((s) => s.kind === 'driver_idle')?.what).toContain('1 owed an act');
  });

  it('never counts the keep-moving case, the nudge itself, as an owed act it must clear', async () => {
    h.state = idleSince.state;
    h.owed = 1;
    h.waits = [];
    h.cases = [
      { id: 'c1', title: "Keep forge's work moving", why: 'waiting', sinceMs: 90 * 60_000 },
    ];
    expect(await kinds()).not.toContain('driver_idle');
    h.waits = [];
  });
});

describe('a usage limit holding every builder silences driver_idle and nothing else (ISS-2094 c9)', () => {
  it('opens no driver_idle while the limit holds, and the same stall again once it does not', async () => {
    h.state = 'idle';
    h.since = new Date(Date.now() - 90 * 60_000).toISOString();
    h.waits = [{ on: 'ISS-1', act: 'dispatch it' }];
    h.limitEnd = new Date(Date.now() + 60 * 60_000);
    expect(await kinds()).not.toContain('driver_idle');
    h.limitEnd = null;
    expect(await kinds()).toContain('driver_idle');
  });

  it('keeps driver_gone under the same limit', async () => {
    h.state = 'none';
    h.limitEnd = new Date(Date.now() + 60 * 60_000);
    expect(await kinds()).toContain('driver_gone');
    h.limitEnd = null;
    h.waits = [];
    h.since = null;
  });
});
