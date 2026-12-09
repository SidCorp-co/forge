import { describe, expect, it } from 'vitest';
import { admissibleLine } from './admissible-line.js';
import { silentlyPassedOver } from './passed-over.js';
import { issueLine } from './work-lines.js';

// ISS-1706: sid-growth's master was placed six times over a high issue and each pass ended with no
// run declared and not one word on the issue. A pass over an urgent issue is said or it is a silence.
// @direct-test-of packages/core/src/masters/admissible-line.ts

const high = { issueId: 'i88', priority: 'high' };
const medium = { issueId: 'i90', priority: 'medium' };
const ended = {
  startedAt: new Date('2026-12-08T20:00:00Z'),
  closeReason: 'turn_ended',
  dispatched: 0,
};
const decided = (at: string) => [{ issueId: 'i88', at: new Date(at) }];

describe('silentlyPassedOver: an urgent issue a pass ended over without a run or a decision', () => {
  it('names a high issue the last pass dispatched nothing for and said nothing about', () => {
    expect(silentlyPassedOver([high, medium], ended, [])).toEqual([high]);
  });
  it('names none where a decision was recorded since the pass began, or a run was declared', () => {
    expect(silentlyPassedOver([high], ended, decided('2026-12-08T20:30:00Z'))).toEqual([]);
    expect(silentlyPassedOver([high], { ...ended, dispatched: 1 }, [])).toEqual([]);
    expect(silentlyPassedOver([high], null, [])).toEqual([]);
  });
  it('reads a decision older than the pass as no word on it', () => {
    expect(silentlyPassedOver([high], ended, decided('2026-12-08T19:00:00Z'))).toEqual([high]);
  });
});

describe('the next pass is told, and the digest moves so it is asked', () => {
  const row = { issueId: 'i88', issueKey: 'ISS-88', priority: 'high' };
  const slots = { held: 1, inUse: 0 };
  it('names the issue and the way to say why, only where it was passed over', () => {
    expect(admissibleLine([{ ...row, passedOver: true }], slots)).toContain(
      'Your last pass ended with ISS-88 admissible and urgent, no run declared and no decision recorded on it',
    );
    expect(admissibleLine([row], slots)).not.toContain('Your last pass ended');
  });
  it('moves the issue line', () => {
    const base = { ...row, status: 'open', relations: [], pullRequests: [] } as never;
    expect(issueLine({ ...(base as object), passedOver: true } as never)).not.toBe(issueLine(base));
  });
});
