// @direct-test-of packages/core/src/masters/promise-hold.ts
import { describe, expect, it } from 'vitest';
import { promiseWaitDue, promiseWaitReadable, promiseWaitsRead } from './promise-hold.js';

const mr = (state: string, open: boolean, unread?: string) => ({
  what: 'merge 351',
  said: 'merge request !351',
  state,
  open,
  ...(unread ? { unread } : {}),
});

describe('a room promise waits on what Forge reads (ISS-2283 c116, FB-1682)', () => {
  const waits = 'merge request 351 merged';

  it('is not due while the request is open, even 26 h past its time', () => {
    expect(promiseWaitDue(waits, true, [], [mr('open, read 03:22Z', true)])).toEqual({
      due: false,
      said: null,
    });
  });

  it('is due once it merges, before its time too, saying what happened', () => {
    const seen = promiseWaitDue(waits, false, [], [mr('merged, read 04:00Z', false)]);
    expect(seen.due).toBe(true);
    expect(seen.said).toContain('merge request !351 (merged, read 04:00Z)');
  });

  it('says Forge cannot read it, due by its time alone, where the host is out of reach', () => {
    const unread = [mr('not read', true, 'no source host is bound')];
    expect(promiseWaitDue(waits, false, [], unread).due).toBe(false);
    const late = promiseWaitDue(waits, true, [], unread);
    expect(late.due).toBe(true);
    expect(late.said).toContain('no source host is bound');
    expect(late.said).toContain('no wake comes by itself');
  });

  it('takes the first of several joined with or, and a release of the project by version', () => {
    const either = 'merge request 351 merged or release 1.4.0';
    expect(
      promiseWaitDue(
        either,
        true,
        [{ version: '1.4.0', state: 'released', open: false }],
        [mr('open', true)],
      ).due,
    ).toBe(true);
    expect(promiseWaitsRead([either, 'variable SMTP_HOST set']).events?.variable).toEqual([
      'SMTP_HOST',
    ]);
  });

  it('reads nothing in words that name no event, so the door refuses them', () => {
    expect(promiseWaitReadable('until the owner merges it')).toBe(false);
    expect(promiseWaitReadable('branch release/production moves from 63634c3f')).toBe(true);
    expect(promiseWaitReadable('question 0b1c2d3e answered')).toBe(true);
  });
});
