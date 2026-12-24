// @direct-test-of packages/core/src/support/receiver-retry.ts
// ISS-2190: a message failed by the receiver timeout while its session was reaped is retried while tries are left.
import { describe, expect, it } from 'vitest';
import { splitOverdue } from './receiver-retry.js';

const at = (id: string, attempt: number) => ({
  id,
  output: { receiver: { state: 'receiving', attempt } },
});

describe('an overdue receiving row', () => {
  it('is retried on its first attempt and failed once RECEIVER_TRIES are spent', () => {
    const { again, spent } = splitOverdue([at('m1', 1), at('m2', 2), at('m3', 3)], 2);
    expect(again.map((r) => r.id)).toEqual(['m1']);
    expect(spent.map((r) => r.id)).toEqual(['m2', 'm3']);
  });
  it('counts a row with no mark as no attempt spent', () => {
    expect(splitOverdue([{ id: 'x', output: null }], 2).again).toHaveLength(1);
  });
  it('fails every row when no tries exist (boundary)', () => {
    expect(splitOverdue([at('m', 0)], 0).spent).toHaveLength(1);
  });
});
