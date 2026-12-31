// @direct-test-of .githooks/pre-push
// @direct-test-of scripts/lib/base-branch.mjs
// @direct-test-of scripts/lib/landing-record.mjs
// @direct-test-of scripts/check-landing-record.mjs
// @gate-input whole-tree — it runs .githooks/pre-push under bash, which the guard cannot see
//
// What the pre-push hook says (ISS-472 round 2), run as git would run it in a fixture repository:
// a `test:changed` that could not run says nothing ran, never that a test is red; and the opt-in
// build measures a new branch from the branch it lands on, refusing by name where none resolves,
// never diffing against the working tree and building nothing.

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordLanding } from './landing-record.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ZERO = '0'.repeat(40);

const AUTHOR = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

/** The environment with no GitHub variable, so the merge target comes from the fixture alone. */
const cleanEnv = (extra) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_'))),
  ...AUTHOR,
  ...extra,
});

let dir = '';

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/**
 * A repository holding the hook, the resolver it calls, and a `test:changed` exiting $FX_EXIT;
 * `landsOn` declares the branch its work lands on in `.forge/landing.json`, the resolver's own row.
 */
function seedRepo(path, branch, landsOn) {
  git(dir, 'init', '-q', '-b', branch, path);
  const files = {
    'package.json': JSON.stringify({
      name: 'fx',
      private: true,
      scripts: {
        'test:changed': 'node -e "process.exit(Number(process.env.FX_EXIT))"',
        // the cheap half of the merge gate; $FX_VERIFY_EXIT stands in for what it finds
        verify: "sh -c 'exit $((FX_VERIFY_EXIT+0))'",
      },
    }),
    'packages/core/package.json': JSON.stringify({
      name: 'fx-core',
      private: true,
      scripts: { build: 'node -e "console.log(\'built fx-core\')"' },
    }),
    'packages/core/a.ts': 'export const a = 1;\n',
    // Core's build imports contracts' dist/, so the hook builds it first; $FX_CONTRACTS_EXIT breaks it.
    'packages/contracts/package.json': JSON.stringify({
      name: 'fx-contracts',
      private: true,
      scripts: {
        build:
          'node -e "console.log(\'built fx-contracts\');process.exit(Number(process.env.FX_CONTRACTS_EXIT||0))"',
      },
    }),
  };
  if (landsOn) files['.forge/landing.json'] = JSON.stringify({ base: landsOn });
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(path, p)), { recursive: true });
    writeFileSync(join(path, p), text);
  }
  for (const p of [
    '.githooks/pre-push',
    'scripts/check-landing-record.mjs',
    'scripts/lib/base-branch.mjs',
    'scripts/lib/landing-record.mjs',
  ]) {
    mkdirSync(dirname(join(path, p)), { recursive: true });
    copyFileSync(join(ROOT, p), join(path, p));
  }
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'seed');
}

/** Run the hook for one pushed new branch at HEAD, as `git push` would hand it the ref list. */
function prePush(cwd, env) {
  const sha = git(cwd, 'rev-parse', 'HEAD');
  const r = spawnSync('bash', [join(cwd, '.githooks/pre-push')], {
    cwd,
    encoding: 'utf8',
    input: `refs/heads/feat ${sha} refs/heads/feat ${ZERO}\n`,
    env: cleanEnv(env),
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

let lone = '';
let clone = '';

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'pre-push-'));
  lone = join(dir, 'lone');
  seedRepo(lone, 'main');
  const seed = join(dir, 'seed');
  seedRepo(seed, 'dev', 'dev');
  const remote = join(dir, 'remote.git');
  git(dir, 'init', '-q', '--bare', '-b', 'dev', remote);
  git(seed, 'push', '-q', remote, 'dev');
  clone = join(dir, 'clone');
  git(dir, 'clone', '-q', remote, clone);
  writeFileSync(join(clone, 'packages/core/b.ts'), 'export const b = 2;\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'core change');
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the cheap half of the merge gate runs before every push (ISS-2028)', () => {
  it('a red check it names stops the push, by its own words', () => {
    const r = prePush(lone, { FX_VERIFY_EXIT: '1' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('a check the merge gate runs is red');
  });

  it('a gate that could not run stops the push and says nothing was checked', () => {
    const r = prePush(lone, { FX_VERIFY_EXIT: '2' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('verify --cheap could not run (exit 2');
  });

  it('SKIP_PREPUSH=1 is the one way past it', () => {
    expect(prePush(lone, { SKIP_PREPUSH: '1', FX_VERIFY_EXIT: '1' }).status).toBe(0);
  });
});

describe('PREPUSH_TEST says what happened', () => {
  it('a test:changed that could not run says nothing ran, not that a test is red', () => {
    const r = prePush(lone, { PREPUSH_TEST: '1', FX_EXIT: '2' });
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      'test:changed could not run (exit 2, the reason is above), so nothing was typechecked or tested',
    );
    expect(r.out).not.toContain('a direct test is red');
  });

  it('a red check says a check is red', () => {
    const r = prePush(lone, { PREPUSH_TEST: '1', FX_EXIT: '1' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('the typecheck or a direct test is red');
  });

  it('a green run lets the push go on', () => {
    const r = prePush(lone, { PREPUSH_TEST: '1', FX_EXIT: '0' });
    expect(r.status).toBe(0);
    expect(r.out).toContain('verify --cheap passed');
  });
});

describe('PREPUSH_BUILD measures a new branch from where it lands', () => {
  it('builds what a new branch changed against its merge target, with no local main', () => {
    const r = prePush(clone, { PREPUSH_BUILD: '1' });
    expect([r.status, r.out]).toEqual([0, expect.stringContaining('validating packages: core')]);
    expect(r.out).toContain('built fx-core');
  });

  it('builds contracts before core, which imports its dist/, in a checkout that never built it', () => {
    const r = prePush(clone, { PREPUSH_BUILD: '1' });
    expect(r.status).toBe(0);
    const contracts = r.out.indexOf('built fx-contracts');
    expect([contracts > -1, contracts < r.out.indexOf('built fx-core')]).toEqual([true, true]);
  });

  it('a contracts build that breaks stops the push by its own name, building nothing after it', () => {
    const r = prePush(clone, { PREPUSH_BUILD: '1', FX_CONTRACTS_EXIT: '1' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('FAIL: contracts build broke, so nothing that depends on it was built');
    expect(r.out).not.toContain('built fx-core');
  });

  it('refuses by name where no merge target resolves, building nothing', () => {
    const r = prePush(lone, { PREPUSH_BUILD: '1' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('no merge target could be derived');
    expect(r.out).toContain('PREPUSH_BUILD has no branch to measure the new branch feat against');
    expect(r.out).not.toContain('no file changes');
  });
});

describe('a landing that skips the merge check is refused (ISS-2403)', () => {
  /** A push of HEAD onto the landing branch, from the tip `origin/dev` holds. */
  const land = () => {
    const head = git(clone, 'rev-parse', 'HEAD');
    const base = git(clone, 'rev-parse', 'origin/dev');
    const r = spawnSync('bash', [join(clone, '.githooks/pre-push')], {
      cwd: clone,
      encoding: 'utf8',
      input: `refs/heads/feat ${head} refs/heads/dev ${base}\n`,
      env: cleanEnv(),
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, head };
  };

  it('refuses by name until a merge check passed at the pushed commit, and only that commit', () => {
    const before = land();
    expect(before.status).toBe(1);
    expect(before.out).toContain('MERGE_CHECK_SKIPPED');
    expect(recordLanding(clone, before.head, '/tmp/report.json')).toBe(true);
    expect(land().status).toBe(0);
    writeFileSync(join(clone, 'packages/core/c.ts'), 'export const c = 3;\n');
    git(clone, 'add', '.');
    git(clone, 'commit', '-q', '-m', 'after the check');
    expect(land().out).toContain('MERGE_CHECK_SKIPPED');
    git(clone, 'reset', '-q', '--hard', before.head);
  });

  it('lets a release record land with no check', () => {
    const base = git(clone, 'rev-parse', 'HEAD');
    mkdirSync(join(clone, 'changelog.d'), { recursive: true });
    writeFileSync(join(clone, 'CHANGELOG.md'), 'release\n');
    git(clone, 'add', '.');
    git(clone, 'commit', '-q', '-m', 'Release');
    const head = git(clone, 'rev-parse', 'HEAD');
    const r = spawnSync('bash', [join(clone, '.githooks/pre-push')], {
      cwd: clone,
      encoding: 'utf8',
      input: `refs/heads/feat ${head} refs/heads/dev ${base}\n`,
      env: cleanEnv(),
    });
    expect(r.status).toBe(0);
    git(clone, 'reset', '-q', '--hard', base);
  });
});
