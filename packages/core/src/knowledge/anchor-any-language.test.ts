/**
 * ISS-2286 c73 (FB-1437): a term or rule anchors to a source file of any language, and the re-check
 * watches that file when it is named without a folder.
 * @direct-test-of packages/core/src/knowledge/module-fields.ts
 * @direct-test-of packages/core/src/knowledge/recheck.ts
 * @direct-test-of packages/contracts/src/module-map.ts
 */
import { describe, expect, it } from 'vitest';
import { RefusalError } from '../lib/refusal.js';
import { codeAnchorOf } from './module-fields.js';
import { anchorsMet, anchorsOf } from './recheck.js';

const codeOf = (f: () => unknown): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof RefusalError ? (e.refusals[0]?.code ?? null) : String(e);
  }
};

describe('a code anchor names a file of any language (ISS-2286 c73)', () => {
  it.each([
    'app/Models/PaygateAccount.php:PaygateAccount',
    'src/main/java/co/sid/Order.java:Order',
    'app/models/user.rb:User',
    'web/src/Cart.vue:setup',
    'packages/core/src/devices/run-slots.ts:slotsFor',
  ])('stores %s as sent', (anchor) => {
    expect(codeAnchorOf(anchor)).toBe(anchor);
  });

  it.each([
    'devices/run-slots',
    'app/Models/PaygateAccount.php',
    'PaygateAccount',
    'app/Models/PaygateAccount:PaygateAccount',
  ])('still refuses %s MODULE_MAP_ANCHOR_SHAPE', (anchor) => {
    expect(codeOf(() => codeAnchorOf(anchor))).toBe('MODULE_MAP_ANCHOR_SHAPE');
  });

  it('the refusal states every limit the check applies', () => {
    expect(() => codeAnchorOf('nope')).toThrow(/an extension of any language/);
    for (const limit of ['letters, digits, `_`, `.`, `@` or `-`', 'a colon', 'dotted for a member'])
      expect(() => codeAnchorOf('nope')).toThrow(limit);
  });
});

describe('the re-check watches a file of any language named without a folder', () => {
  it('a PHP file named alone is an anchor a landing that changes it meets', () => {
    const anchors = anchorsOf('PaygateAccount.php:PaygateAccount');
    expect(anchors.paths).toContain('PaygateAccount.php');
    const met = anchorsMet(anchors, {
      by: 'ISS-1',
      paths: ['PaygateAccount.php'],
      text: '',
      rules: [],
    });
    expect(met.length).toBeGreaterThan(0);
  });
});
