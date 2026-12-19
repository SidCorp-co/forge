import { describe, expect, it } from 'vitest';
import { holdOffOf, withHolds } from './owed-held.js';
import type { IssueHold } from './ports.js';

// ISS-1893: a hold never removes an open issue from the master's line. The rows a decision holds join
// the line with the hold as data; a lapsed or lifted hold is no hold, so the row is plain admissible.
// @direct-test-of packages/core/src/standing/master-owed.ts

const row = (issueId: string, priority: string | null) => ({
  issueId,
  issueKey: `ISS-${issueId}`,
  projectId: 'p',
  title: null,
  description: null,
  priority,
  category: null,
  status: 'open',
  ageMinutes: 1,
  relations: [],
  mergedAt: null,
  branch: null,
  pullRequests: [],
});

const hold: IssueHold = {
  decision: 'Wait.',
  why: 'freeze',
  until: '2026-12-18',
  condition: null,
  by: 'agent:m1',
};

describe('withHolds: a hold keeps the issue on the line, with the hold as data (ISS-1893)', () => {
  it('lists a held non-critical row, high or medium, dated or conditional, each carrying its hold', () => {
    const line = [row('91', 'high')];
    const held = [row('88', 'high'), row('90', 'medium'), row('89', 'critical')];
    const standings = {
      heldIssues: new Set(['88', '89', '90']),
      holds: new Map([
        ['88', hold],
        ['89', hold],
        ['90', { ...hold, until: null, condition: 'ISS-5 ships' }],
      ]),
    };
    const out = withHolds(line, held, standings);
    expect(out.map((a) => a.issueId)).toEqual(['91', '88', '90', '89']);
    expect(out.find((a) => a.issueId === '91')?.hold).toBeUndefined();
    expect(out.find((a) => a.issueId === '88')?.hold).toEqual(hold);
    expect(out.find((a) => a.issueId === '90')?.hold?.condition).toBe('ISS-5 ships');
  });

  it('a lapsed or lifted hold is no hold: its row stays a plain admissible one', () => {
    const standings = { heldIssues: new Set<string>() };
    const out = withHolds([row('88', 'medium')], [], standings);
    expect(out).toHaveLength(1);
    expect(out[0]?.hold).toBeUndefined();
  });
});

describe('holdOffOf: the ids the read lists apart, whatever their priority (ISS-1893)', () => {
  it('names every held issue, no priority exempt', () => {
    const standings = { heldIssues: new Set(['a', 'b']) };
    expect(holdOffOf(standings)).toEqual(['a', 'b']);
  });
});
