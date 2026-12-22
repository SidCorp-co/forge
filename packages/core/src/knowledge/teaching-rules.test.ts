// @direct-test-of packages/core/src/knowledge/teaching-rules.ts
import { TEACHING_TEXT_MAX_BYTES, type TeachingEntry } from '@forge/contracts/teaching';
import { describe, expect, it } from 'vitest';
import { RefusalError } from '../lib/refusal.js';
import {
  effectiveTeaching,
  lockedBelow,
  type TeachingLayer,
  validateTeaching,
} from './teaching-rules.js';

const entry = (slug: string, body: string, over: Partial<TeachingEntry> = {}): TeachingEntry => ({
  slug,
  title: slug,
  body,
  version: 1,
  doors: [],
  locked: false,
  ...over,
});
const layer = (scope: TeachingLayer['scope'], ...entries: TeachingEntry[]): TeachingLayer => ({
  scope,
  entries: new Map(entries.map((e) => [e.slug, e])),
});
const checks = { required: ['a', 'b'], doorExists: (id: string) => id === 'issues.merge' };
const codeOf = (fn: () => void): string | undefined => {
  try {
    fn();
  } catch (err) {
    return err instanceof RefusalError ? err.refusals[0]?.code : String(err);
  }
  return undefined;
};

describe('teaching precedence', () => {
  it('lets a higher tier take a slug from a lower one', () => {
    const got = effectiveTeaching([
      layer('platform', entry('a', 'base')),
      layer('org', entry('a', 'org')),
    ]);
    expect(got.get('a')).toMatchObject({ body: 'org', from: 'org' });
  });

  it('keeps a locked lower entry against a higher tier that names the slug anyway', () => {
    const layers = [
      layer('platform', entry('a', 'base', { locked: true })),
      layer('project', entry('a', 'mine')),
    ];
    expect(effectiveTeaching(layers).get('a')).toMatchObject({ body: 'base', from: 'platform' });
    expect(lockedBelow(layers.slice(0, 1), 'a')?.scope).toBe('platform');
    expect(lockedBelow(layers.slice(0, 1), 'b')).toBeNull();
  });
});

describe('teaching validation', () => {
  const base = layer('platform', entry('a', 'one'), entry('b', 'two'));

  it('accepts a set that holds every required text within the budget', () => {
    expect(codeOf(() => validateTeaching([base], checks))).toBeUndefined();
  });

  it('refuses a set missing a required text, naming it', () => {
    const got = () => validateTeaching([layer('platform', entry('a', 'one'))], checks);
    expect(codeOf(got)).toBe('TEACHING_REQUIRED_MISSING');
    expect(got).toThrow(/`b`/);
  });

  it('counts a required text a lower tier holds as present', () => {
    expect(
      codeOf(() => validateTeaching([base, layer('org', entry('a', 'mine'))], checks)),
    ).toBeUndefined();
  });

  it('refuses a text over the byte budget at its edge and passes the edge itself', () => {
    const edge = 'x'.repeat(TEACHING_TEXT_MAX_BYTES);
    expect(
      codeOf(() => validateTeaching([base, layer('org', entry('a', edge))], checks)),
    ).toBeUndefined();
    expect(
      codeOf(() => validateTeaching([base, layer('org', entry('a', `${edge}x`))], checks)),
    ).toBe('TEACHING_TEXT_OVER_BUDGET');
  });

  it('counts bytes, not characters', () => {
    const wide = '\u00e9'.repeat(TEACHING_TEXT_MAX_BYTES / 2 + 1);
    expect(codeOf(() => validateTeaching([base, layer('org', entry('a', wide))], checks))).toBe(
      'TEACHING_TEXT_OVER_BUDGET',
    );
  });

  it('refuses a text teaching a door this build does not serve, naming the door', () => {
    const got = () =>
      validateTeaching(
        [base, layer('org', entry('a', 'x', { doors: ['issues.merge', 'no.such'] }))],
        checks,
      );
    expect(codeOf(got)).toBe('TEACHING_DOOR_UNKNOWN');
    expect(got).toThrow(/`no.such`/);
  });
});
