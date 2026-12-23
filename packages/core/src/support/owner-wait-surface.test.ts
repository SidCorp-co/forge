import { describe, expect, it } from 'vitest';
import { waitsOfTheOwner } from './owner-wait-surface.js';
import type { Wait } from './wait-reminder-waits.js';

const wait = (id: string, ...owes: string[]): Wait => ({
  id,
  ask: id,
  recommended: null,
  since: null,
  owes: owes.map((userId) => ({ userId, name: userId, mention: null })),
  link: '',
  escalated: false,
});

describe('waitsOfTheOwner (ISS-2112)', () => {
  const waits = [
    wait('tung-only', 'tung'),
    wait('both', 'tung', 'boss'),
    wait('boss', 'boss'),
    wait('nobody'),
  ];

  it('keeps a decider’s own wait out of the owner’s thread', () => {
    expect(waitsOfTheOwner(waits, 'tung', 'boss').map((w) => w.id)).toEqual([
      'both',
      'boss',
      'nobody',
    ]);
  });

  it('names no decider, or the owner as decider: every wait stays', () => {
    expect(waitsOfTheOwner(waits, undefined, 'boss')).toHaveLength(4);
    expect(waitsOfTheOwner(waits, 'boss', 'boss')).toHaveLength(4);
  });
});
