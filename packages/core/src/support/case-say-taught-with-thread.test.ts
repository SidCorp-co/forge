// @direct-test-of packages/core/src/support/guard-teaching.ts
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// ISS-1717 criterion 20 (judge, 0.4.0-dev.1000): since ISS-1695 a case opened from a room names the
// thread the need arose in, so every text that teaches `support.case_say { title, ... }` has to teach
// `thread` with it, or following the taught advice is refused.
const root = join(import.meta.dirname, '..');
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });

/** Every taught opening of a case: the example from `case_say { title` to its closing brace. */
function taughtOpenings(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/case_say \{ title[^\n]*?\} \}|case_say \{ title[^\n}]*\}/g)) {
    out.push(m[0]);
  }
  return out;
}

describe('every taught case_say that opens a case names its thread (rule: taught-case-names-thread)', () => {
  it('finds a thread-less example', () => {
    expect(
      taughtOpenings('use support.case_say { title, body, waitOn: { role: master } } now'),
    ).toHaveLength(1);
    expect(taughtOpenings('support.case_say { title, body, thread, waitOn? }')[0]).toContain(
      'thread',
    );
  });

  it('has `thread` in each taught example across the served texts', () => {
    const lacking: string[] = [];
    let seen = 0;
    for (const file of sources(root)) {
      for (const example of taughtOpenings(readFileSync(file, 'utf8'))) {
        seen += 1;
        if (!/\bthread\b/.test(example)) lacking.push(`${file.slice(root.length)}: ${example}`);
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(lacking).toEqual([]);
  });
});
