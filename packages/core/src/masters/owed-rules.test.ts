// @direct-test-of packages/core/src/masters/owed-rules.ts
import { describe, expect, it } from 'vitest';
import { ruleFindingsLine } from './owed-rules.js';

describe('ruleFindingsLine (ISS-1539)', () => {
  it('names each rule with no card and the day it was first found', () => {
    const line = ruleFindingsLine([
      { slug: 'zz-planted', firstSeen: '2026-12-03' },
      { slug: 'zz-other', firstSeen: '2026-12-04' },
    ]);
    expect(line).toContain(
      '2 rules with no spec card (zz-planted since 2026-12-03; zz-other since 2026-12-04)',
    );
    expect(line).toContain('stays in force');
  });

  it('says nothing where no finding stands', () => {
    expect(ruleFindingsLine([])).toBe('');
    expect(ruleFindingsLine(undefined)).toBe('');
  });
});
