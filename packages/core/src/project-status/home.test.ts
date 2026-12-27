import type { IssueStandingList } from '@forge/contracts/issue-standing';
import { describe, expect, it } from 'vitest';
import { deliveryOf } from './home.js';

const row = (key: string, stuck: string | null, inFlight = false) =>
  ({
    key,
    title: key,
    writtenLang: null,
    status: 'in_progress',
    priority: 'medium',
    standing: { inFlight, step: null, touchedAt: '2026-12-27T00:00:00Z', times: { stuck } },
  }) as unknown as IssueStandingList['issues'][number];

describe('the home read counts what is at risk (REQ-41 BC-13)', () => {
  it('counts the open issues core reads as stuck, apart from what runs', () => {
    const got = deliveryOf({
      issues: [row('ISS-1', 'due'), row('ISS-2', 'held'), row('ISS-3', null, true)],
      counts: { open: 3 } as IssueStandingList['counts'],
    });
    expect([got.open, got.running, got.atRisk]).toEqual([3, 1, 2]);
  });
});
