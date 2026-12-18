// @direct-test-of scripts/check-explained-outcomes.mjs
// @direct-test-of scripts/conformance-status.mjs
// @direct-test-of scripts/verify.mjs
//
// ISS-1571: each recorded case goes red naming its own rule when its explanation is planted away.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { judgeExplained } from './explained-outcomes.mjs';
import { ROOT } from './gate.mjs';

const real = (p) => (existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), 'utf8') : null);
const planted = (path, from, to) => (p) => {
  const t = real(p);
  return p === path && t !== null ? t.replaceAll(from, to) : t;
};
const rules = (read) => judgeExplained(read).map((f) => f.rule);

describe('explained outcomes', () => {
  it('holds on the tree', () => expect(judgeExplained(real)).toEqual([]));
  it('names the constraint case when no test calls closeBox past the door', () =>
    expect(
      rules(planted('packages/core/tests/integration/boxes-e2e.test.ts', 'closeBox(', 'x(')),
    ).toEqual(['EXPLAIN_CONSTRAINT_UNNAMED']));
  it('names the lent case when the run read drops the lend', () =>
    expect(
      rules(planted('packages/core/src/runs/facts.ts', '[RUN_LENT_METADATA_KEY]', '.runLent')),
    ).toEqual(['EXPLAIN_LENT_UNREAD']));
  it('names the held case when the page drops the reason', () =>
    expect(
      rules(
        planted(
          'packages/web-v2/src/features/releases/components/release-held.tsx',
          '.reason',
          '.x',
        ),
      ),
    ).toEqual(['EXPLAIN_HELD_UNSHOWN']));
  it('refuses a file that is gone', () =>
    expect(rules((p) => (p.endsWith('release-held.ts') ? null : real(p)))).toEqual([
      'EXPLAIN_HELD_UNSHOWN',
    ]));
});
