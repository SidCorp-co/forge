/** @direct-test-of ./merge-stamp-skip.ts */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./issue-prefix-read.js', () => ({
  issueRefFormatter: async () => (n: number) => `ISS-${n}`,
}));
vi.mock('./ports.js', () => ({ readLandingBranches: async () => ({ promotes: [] }) }));

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import type { Tx } from '../db/client.js';
import { overIssueStampSkip } from './merge-stamp-skip.js';

/** A tx whose one issue read answers `row`. */
function txReading(row: { projectId: string; issSeq: number; status: string } | null): Tx {
  const chain = { from: () => chain, where: () => chain, limit: async () => (row ? [row] : []) };
  return { select: () => chain } as unknown as Tx;
}

// adminhub-api MR 5162 (FB-528, ISS-1521): a merge stamped ISS-2, closed and unrelated, as landed
describe('overIssueStampSkip', () => {
  const linked = { issueId: 'b', callIssueId: 'a', namedBy: 'branch-tail' } as const;

  it.each(ISSUE_TERMINAL_STATUSES)(
    'leaves a linked %s issue unstamped, naming what read it',
    async (status) => {
      const skip = await overIssueStampSkip(
        txReading({ projectId: 'p', issSeq: 2, status }),
        linked,
      );
      expect(skip?.status).toBe(status);
      expect(skip?.detail).toContain('ISS-2');
      expect(skip?.detail).toContain("numbers the request's branch ends with");
    },
  );

  it('stamps a linked issue still open', async () => {
    const skip = await overIssueStampSkip(
      txReading({ projectId: 'p', issSeq: 50, status: 'in_progress' }),
      linked,
    );
    expect(skip).toBeNull();
  });

  it('keeps the route rules for the issue the call names, closed or not', async () => {
    const skip = await overIssueStampSkip(
      txReading({ projectId: 'p', issSeq: 50, status: 'closed' }),
      {
        ...linked,
        issueId: 'a',
      },
    );
    expect(skip).toBeNull();
  });
});
