/**
 * The close guard holds on a failing verdict and on what is pending, never on a criterion nobody has
 * judged yet (ISS-1638: that criterion is a watch).
 *
 * @direct-test-of packages/core/src/issues/close-live-unmet.ts
 */

import { describe, expect, it, vi } from 'vitest';

const rows = vi.hoisted(() => ({ live: [] as unknown[] }));
vi.mock('./criteria/store.js', () => ({ listCriteria: vi.fn(async () => rows.live) }));
const MIXED = [
  { id: 'c1', n: 1, latest: { verdict: 'maybe', createdAt: '2030-01-01T00:00:00Z' } },
  { id: 'c2', n: 2, latest: { verdict: 'pass', createdAt: '2030-01-01T00:00:00Z' } },
];
vi.mock('./design-record.js', () => ({ criterionRoutesOf: vi.fn(async () => new Map()) }));
vi.mock('./record-events/decision-read.js', () => ({
  reasonedDecisionsOn: vi.fn(async () => [
    { why: 'waits on a live turn', until: new Date('2099-01-01'), condition: null },
  ]),
}));
const adoption = vi.hoisted(() => ({ refs: null as unknown }));
vi.mock('./adoption-delivery.js', () => ({
  readAdoptionDelivery: vi.fn(async () => ({ refs: adoption.refs, shortfall: null })),
}));
vi.mock('./release-evidence.js', () => ({ reopenedAtOf: vi.fn(async () => new Map()) }));

import { awaitingReleaseNoCriteriaFault, liveUnmetFault } from './close-live-unmet.js';

const ctx = {
  issue: { id: 'i1' },
  from: 'awaiting_release',
  to: 'closed',
  executor: { execute: vi.fn(async () => [{ kind: null, open_questions: 0 }]) },
} as never;

describe('liveUnmetFault', () => {
  it('refuses a close of an issue with no live criterion, by a release', async () => {
    rows.live = [];
    const fault = await liveUnmetFault(ctx, new Set(), true, true);
    expect(fault?.code).toBe('CLOSE_NO_CRITERIA');
    expect(fault?.detail).toContain('no live acceptance criterion');
    expect(fault?.detail).toContain('PUT /api/issues/i1/criteria');
  });

  it("leaves the holder's close of a criteria-free issue to its own rules (ISS-1062 bare claim)", async () => {
    rows.live = [];
    expect(await liveUnmetFault(ctx, new Set(), false)).toBeNull();
  });

  it('lets an issue whose one live criterion passed close', async () => {
    rows.live = [MIXED[1]];
    expect(await liveUnmetFault(ctx, new Set(), true)).toBeNull();
  });

  it('never holds a close over a criterion nobody judged: it is a watch (ISS-1638)', async () => {
    rows.live = [{ id: 'c3', n: 3, latest: null }];
    expect(await liveUnmetFault(ctx, new Set(), true, true)).toBeNull();
    expect(await liveUnmetFault(ctx, new Set(), false)).toBeNull();
  });

  it("never holds a close over an agent's decision with a pending `until` (ISS-1682)", async () => {
    rows.live = [MIXED[1]];
    expect(await liveUnmetFault(ctx, new Set(), true, true)).toBeNull();
  });

  it('still holds a close over a criterion whose newest verdict is a fail, and names it', async () => {
    rows.live = [
      { id: 'c4', n: 4, latest: { verdict: 'fail', createdAt: '2030-01-01T00:00:00Z' } },
    ];
    const fault = await liveUnmetFault(ctx, new Set(), false);
    expect(fault?.code).toBe('CLOSE_LIVE_CRITERION_UNMET');
    expect(fault?.detail).toContain('criterion 4');
    expect(fault?.detail).toContain('/watches');
  });

  it('holds a close over a criterion whose newest verdict is short, as it does a fail (ISS-1742)', async () => {
    rows.live = [
      { id: 'c5', n: 5, latest: { verdict: 'short', createdAt: '2030-01-01T00:00:00Z' } },
    ];
    for (const byRelease of [true, false]) {
      const fault = await liveUnmetFault(ctx, new Set(), byRelease);
      expect(fault?.code).toBe('CLOSE_LIVE_CRITERION_UNMET');
      expect(fault?.detail).toContain('criterion 5');
    }
  });

  it('lets it through once the holder moved that criterion out', async () => {
    rows.live = [
      { id: 'c4', n: 4, latest: { verdict: 'fail', createdAt: '2030-01-01T00:00:00Z' } },
    ];
    expect(await liveUnmetFault(ctx, new Set([4]), false)).toBeNull();
  });

  it('refuses the move into awaiting_release of an issue with no live criterion, naming the route (ISS-1748)', async () => {
    rows.live = [];
    const fault = await awaitingReleaseNoCriteriaFault(ctx);
    expect(fault?.code).toBe('AWAITING_RELEASE_NO_CRITERIA');
    expect(fault?.detail).toContain('PUT /api/issues/i1/criteria');
  });

  it('lets the move into awaiting_release through once a live criterion stands (ISS-1748)', async () => {
    rows.live = [{ id: 'c6', n: 1, latest: null }];
    expect(await awaitingReleaseNoCriteriaFault(ctx)).toBeNull();
  });

  it('lets an adoption-only issue with no criterion into awaiting_release: its record is what landed (REQ-5 BC-17)', async () => {
    rows.live = [];
    adoption.refs = [{ contract: 'c', version: '1.0.0' }];
    expect(await awaitingReleaseNoCriteriaFault(ctx)).toBeNull();
    adoption.refs = null;
  });
});
