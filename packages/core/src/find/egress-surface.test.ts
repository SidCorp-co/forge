// @direct-test-of packages/core/src/find/egress-surface.ts
import { FIND_TYPES } from '@forge/contracts/find';
import { describe, expect, it } from 'vitest';
import { EGRESS_WITHHELD_TEXT, egressAt, isEgressSurface } from '../lib/data-egress.js';
import { FIND_SURFACE, findHitAt, findSurfaceOf } from './egress-surface.js';

const hit = (type: (typeof FIND_TYPES)[number]) => ({
  type,
  title: `a ${type} title`,
  excerpt: `a ${type} excerpt`,
});

describe('a find hit takes its class from the one egress table', () => {
  it('declares every find type, each on a surface the table declares (an undeclared type is refused)', () => {
    for (const t of FIND_TYPES) expect(isEgressSurface(FIND_SURFACE[t])).toBe(true);
  });

  it('lists a feedback hit by metadata alone at no_egress, where fetch refuses it too (red before: the list leaked it)', () => {
    const listed = findHitAt('no_egress', hit('feedback'), false);
    expect(listed.title).toBe(EGRESS_WITHHELD_TEXT);
    expect(listed.excerpt).toBe('');
    expect(egressAt('no_egress', findSurfaceOf('feedback', false), '').ok).toBe(false);
  });

  it('answers the same for every type in the list as at the fetch: withheld exactly where the table withholds', () => {
    for (const type of FIND_TYPES) {
      for (const onFeedback of [false, true]) {
        const withheld = !egressAt('no_egress', findSurfaceOf(type, onFeedback), '').ok;
        const listed = findHitAt('no_egress', hit(type), onFeedback);
        expect(listed.title === EGRESS_WITHHELD_TEXT).toBe(withheld);
      }
    }
  });

  it('withholds a decision written on a feedback item and reads one written on an issue (red before: both read as memory)', () => {
    expect(findHitAt('no_egress', hit('decision'), true).title).toBe(EGRESS_WITHHELD_TEXT);
    expect(findHitAt('no_egress', hit('decision'), false).title).toBe('a decision title');
  });

  it('reads product hits as stored at every level', () => {
    for (const level of ['off', 'redact', 'no_egress'] as const) {
      expect(findHitAt(level, hit('issue'), false)).toEqual(hit('issue'));
    }
  });
});
