// @direct-test-of packages/core/src/support/receiver-wait-settle.ts
// ISS-2111 criterion 13: a wait settles by core's own record of the work it names, in the same act.
import { ISSUE_DISPATCH_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { describe, expect, it } from 'vitest';
import { keyPatternOf, settlesWait } from './receiver-wait-settle.js';

const born = new Date('2026-12-24T01:00:00Z');
const later = new Date('2026-12-24T02:00:00Z');
const earlier = new Date('2026-12-24T00:00:00Z');

describe('a wait is settled by an outcome recorded after it began', () => {
  it('settles on a landing mark recorded after the wait, whatever the status', () => {
    expect(
      settlesWait(born, { kind: 'status', status: 'in_progress', mergedAt: later, at: later }),
    ).toBe(true);
  });
  it.each([...ISSUE_DISPATCH_TERMINAL_STATUSES])('settles when the issue moves to %s', (status) => {
    expect(settlesWait(born, { kind: 'status', status, mergedAt: null, at: later })).toBe(true);
  });
  it.each(['open', 'in_progress', 'reopen', 'needs_info', 'on_hold'])(
    'leaves the wait live when the issue moves to %s with no landing mark',
    (status) => {
      expect(settlesWait(born, { kind: 'status', status, mergedAt: null, at: later })).toBe(false);
    },
  );
  it('settles on a verdict and on an answer recorded after the wait', () => {
    expect(settlesWait(born, { kind: 'verdict', at: later })).toBe(true);
    expect(settlesWait(born, { kind: 'answer', at: later })).toBe(true);
  });
  it('never settles a wait on an outcome recorded before it began (boundary: the same instant too)', () => {
    expect(
      settlesWait(born, { kind: 'status', status: 'closed', mergedAt: earlier, at: earlier }),
    ).toBe(false);
    expect(settlesWait(born, { kind: 'verdict', at: born })).toBe(false);
  });
});

describe('the issue key a wait names', () => {
  const re = (seq: number, text: string) =>
    new RegExp(keyPatternOf(seq).replace(/\\m/g, '\\b').replace(/\\M/g, '\\b'), 'i').test(text);
  it('matches the key whole, never a longer one', () => {
    expect(re(2111, 'waiting on ISS-2111 to land')).toBe(true);
    expect(re(211, 'waiting on ISS-2111 to land')).toBe(false);
    expect(re(2111, '{"issue":"ISS-2111"}')).toBe(true);
  });
});
