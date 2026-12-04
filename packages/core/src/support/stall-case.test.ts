// @direct-test-of packages/core/src/support/stall.ts
// @direct-test-of packages/core/src/support/keep-moving-title.ts
// FB-924, FB-925 (ISS-1577 extra fix): a case left unanswered while the work itself moves is not a
// stall. Its first act is another nudge, which says into the same case and so repeats the loop.
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: 'idle' as string,
  live: [] as unknown[],
  owed: 1,
  cases: [{ id: 'c1', title: "Keep forge's work moving", why: 'waiting', sinceMs: 90 * 60_000 }],
}));

vi.mock('../cases/index.js', () => ({ casesOwedMaster: async () => h.cases }));
vi.mock('../jobs/index.js', () => ({ listHeldJobs: async () => [] }));
vi.mock('../masters/index.js', () => ({
  readMasterStanding: async () => ({ state: h.state, since: null, lastPass: null }),
  readMasterOwedNow: async () => ({ work: { admissible: 0, owed: h.owed } }),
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
