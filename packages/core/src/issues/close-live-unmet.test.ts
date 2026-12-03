/**
 * The close guard reads a verdict kind as an unknown string (ISS-1538): only `pass` lets a criterion
 * through, so a kind added later holds by default. The column's CHECK refuses an unknown kind in a
 * database, so this plants it at the reader, where the e2e cannot.
 *
 * @direct-test-of packages/core/src/issues/close-live-unmet.ts
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('./criteria/store.js', () => ({
  listCriteria: vi.fn(async () => [
    { id: 'c1', n: 1, latest: { verdict: 'maybe', createdAt: '2030-01-01T00:00:00Z' } },
    { id: 'c2', n: 2, latest: { verdict: 'pass', createdAt: '2030-01-01T00:00:00Z' } },
  ]),
}));
vi.mock('./design-record.js', () => ({ criterionRoutesOf: vi.fn(async () => new Map()) }));
vi.mock('./record-events/decision-read.js', () => ({ reasonedDecisionsOn: vi.fn(async () => []) }));
vi.mock('./release-evidence.js', () => ({ reopenedAtOf: vi.fn(async () => new Map()) }));

import { liveUnmetFault } from './close-live-unmet.js';

const ctx = {
  issue: { id: 'i1' },
  from: 'awaiting_release',
  to: 'closed',
  executor: { execute: vi.fn(async () => [{ kind: null, open_questions: 0 }]) },
} as never;

describe('liveUnmetFault', () => {
  it('holds a verdict kind it has never heard of, and names it', async () => {
    const fault = await liveUnmetFault(ctx, new Set(), false);
    expect(fault?.code).toBe('CLOSE_LIVE_CRITERION_UNMET');
    expect(fault?.detail).toContain('criterion 1');
    expect(fault?.detail).toContain('`maybe`');
    expect(fault?.detail).not.toContain('criterion 2:');
  });

  it('lets it through once the holder moved that criterion out', async () => {
    expect(await liveUnmetFault(ctx, new Set([1]), false)).toBeNull();
  });
});
