import { supportReadRequestSchema } from '@forge/contracts/support';
import { supportCheckResultRequestSchema } from '@forge/contracts/support-channel';
import { describe, expect, it } from 'vitest';
import { checkThreadOf } from './rules.js';

const notice = checkThreadOf('stale-issues-forge', '5a55edb7294f');
const keyless = checkThreadOf('owner-evening-forge', '2026-12-22-51bdb0f8');

describe('the check id an owner notice states is one the check-results door takes', () => {
  it('takes the notice id, and the date id of a scheduled check', () => {
    for (const check of [notice, keyless, checkThreadOf('morning-shop', '2026-12-22')]) {
      expect(supportCheckResultRequestSchema.safeParse({ check, finding: null }).success).toBe(
        true,
      );
      expect(supportReadRequestSchema.safeParse({ name: 'morning-check', check }).success).toBe(
        true,
      );
    }
  });

  it('takes a long project slug in the notice name', () => {
    const long = checkThreadOf(`stale-issues-${'a'.repeat(50)}`, '5a55edb7294f');
    expect(supportCheckResultRequestSchema.safeParse({ check: long, finding: null }).success).toBe(
      true,
    );
  });

  it('still refuses a malformed id, saying the shapes it takes', () => {
    for (const bad of [
      'check:stale-issues-forge:5a55edb7294',
      'check:stale-issues-forge:5A55EDB7294F',
      'check:stale-issues-forge:2026-12',
      'check:stale-issues-forge:2026-12-22-51bdb0',
      'check:stale-issues-forge:',
      'stale-issues-forge:5a55edb7294f',
    ]) {
      const out = supportCheckResultRequestSchema.safeParse({ check: bad, finding: null });
      expect(out.success).toBe(false);
      expect(out.error?.issues[0]?.message).toMatch(/<YYYY-MM-DD>-<8 hex> or <12 hex/);
    }
  });
});
