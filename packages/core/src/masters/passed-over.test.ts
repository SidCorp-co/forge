import { describe, expect, it } from 'vitest';
import { admissibleLine } from './admissible-line.js';
import { silentlyPassedOver } from './passed-over.js';
import { issueLine } from './work-lines.js';

// ISS-1706: a pass over an urgent issue is said or it is a silence.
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

describe('ISS-2284 c75: a word or a run since the issue became ready is not forgotten', () => {
  const readyAt = new Date('2026-12-08T10:00:00Z');
  const now = new Date('2026-12-08T21:00:00Z');
  const lastShort = { ...ended, startedAt: new Date('2026-12-08T20:00:00Z') };
  it('names none where an earlier pass declared a run over it', () => {
    const ready = [{ issueId: 'i88', readyAt, declared: true }];
    expect(silentlyPassedOver([high], lastShort, [], ready, now)).toEqual([]);
  });
  it('names none where a decision stands from a pass before the last', () => {
    const ready = [{ issueId: 'i88', readyAt, declared: false }];
    expect(
      silentlyPassedOver([high], lastShort, decided('2026-12-08T11:00:00Z'), ready, now),
    ).toEqual([]);
  });
  it('names one whose only decision is older than it became ready, or has lapsed', () => {
    const ready = [{ issueId: 'i88', readyAt, declared: false }];
    expect(
      silentlyPassedOver([high], lastShort, decided('2026-12-08T09:00:00Z'), ready, now),
    ).toEqual([high]);
    const lapsed = [
      {
        issueId: 'i88',
        at: new Date('2026-12-08T11:00:00Z'),
        until: new Date('2026-12-08T12:00:00Z'),
      },
    ];
    expect(silentlyPassedOver([high], lastShort, lapsed, ready, now)).toEqual([high]);
  });
});

describe('the next pass is told, and the digest moves so it is asked', () => {
  const row = { issueId: 'i88', issueKey: 'ISS-88', priority: 'high' };
  const slots = { held: 1, inUse: 0 };
  it('names the issue and the way to say why, only where it was passed over', () => {
    expect(admissibleLine([{ ...row, passedOver: true }], slots)).toContain(
      'Your last pass ended with ISS-88 admissible and urgent, and no pass has declared a run or recorded a decision on it since it became ready',
    );
    expect(admissibleLine([row], slots)).not.toContain('Your last pass ended');
  });
  it('moves the issue line', () => {
    const base = { ...row, status: 'open', relations: [], pullRequests: [] } as never;
    expect(issueLine({ ...(base as object), passedOver: true } as never)).not.toBe(issueLine(base));
  });
});
