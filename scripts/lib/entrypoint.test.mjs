// @direct-test-of scripts/lib/entrypoint.mjs
// @direct-test-of scripts/next-runner-version.mjs
// @direct-test-of scripts/cut-runner-tag.mjs
//
// A script reached through a symlink did nothing and exited 0: its entry guard compared
// `import.meta.url` (the real file) with a URL built from argv[1] (the link).

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runsDirectly } from './entrypoint.mjs';

const scripts = fileURLToPath(new URL('..', import.meta.url));
let dir;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'entrypoint-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('runsDirectly', () => {
  const self = join(scripts, 'next-runner-version.mjs');
  const url = pathToFileURL(self).href;

  it('holds for the script named as written and through a symlink to it', () => {
    const link = join(dir, 'link.mjs');
    symlinkSync(self, link);
    expect(runsDirectly(url, self)).toBe(true);
    expect(runsDirectly(url, link)).toBe(true);
  });

  it('does not hold for another script, a missing path or no argv[1]', () => {
    expect(runsDirectly(url, join(scripts, 'cut-runner-tag.mjs'))).toBe(false);
    expect(runsDirectly(url, join(dir, 'missing.mjs'))).toBe(false);
    expect(runsDirectly(url, undefined)).toBe(false);
  });
});

describe('a runner release script run through a symlink runs its main', () => {
  for (const [name, refusal] of [
    ['next-runner-version.mjs', /--sha <commit> is required/],
    ['cut-runner-tag.mjs', /usage: cut-runner-tag\.mjs/],
  ]) {
    it(`${name} refuses its missing arguments instead of exiting 0 silently`, () => {
      const link = join(dir, `via-${name}`);
      symlinkSync(join(scripts, name), link);
      const run = spawnSync(process.execPath, [link], { encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(refusal);
    });
  }
});
