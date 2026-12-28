// @gate-input whole-tree — it lists worktrees and branches of a fixture repository, which the guard counts as the root
// @direct-test-of scripts/check-migration-order.mjs
// @direct-test-of scripts/lib/migration-order.mjs
//
// Debt 2b1fc2bb: `Next free:` read origin alone, so two builders in local trees took one number while
// another tree held higher ones unpushed. The number now clears every local branch and worktree;
// the verdict is still the open set's, so a local tree never refuses anybody.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATION_ORDER = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'check-migration-order.mjs',
);
const JOURNAL = 'packages/core/drizzle/migrations/meta/_journal.json';
const AUTHOR = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const DAY = 86_400_000;
const T0 = 1_800_000_000_000;

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...AUTHOR } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const entry = (idx, day, tag = `000${idx}_m${idx}`) => ({
  idx,
  version: '7',
  when: T0 + day * DAY,
  tag,
  breakpoints: true,
});
const BASE = [entry(0, 0), entry(1, 1)];
function writeJournal(root, entries) {
  mkdirSync(dirname(join(root, JOURNAL)), { recursive: true });
  writeFileSync(
    join(root, JOURNAL),
    `${JSON.stringify({ version: '7', dialect: 'postgresql', entries }, null, 2)}\n`,
  );
}

let dir = '';
let tree = '';
let parked = '';
let broken = '';

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'migration-next-free-'));
  const seed = join(dir, 'seed');
  const remote = join(dir, 'remote.git');
  git(dir, 'init', '-q', '-b', 'dev', seed);
  writeJournal(seed, BASE);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'base');
  git(dir, 'init', '-q', '--bare', '-b', 'dev', remote);
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-q', 'origin', 'dev');

  tree = join(dir, 'tree');
  git(dir, 'clone', '-q', remote, tree);
  git(tree, 'checkout', '-q', '-b', 'mine');
  writeJournal(tree, [...BASE, entry(2, 2, '0002_mine')]);

  // A branch committed in a worktree since removed: unpushed, on no tree, its number still taken.
  const gone = join(dir, 'gone');
  git(tree, 'worktree', 'add', '-q', '-b', 'held', gone, 'origin/dev');
  writeJournal(gone, [...BASE, entry(2, 6, '0002_held')]);
  git(gone, 'commit', '-q', '-am', 'held');
  git(tree, 'worktree', 'remove', gone);

  // A worktree holding a migration it has not even committed.
  parked = join(dir, 'parked');
  git(tree, 'worktree', 'add', '-q', '--detach', parked, 'origin/dev');
  writeJournal(parked, [...BASE, entry(2, 4, '0002_parked')]);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function migrationOrder() {
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (k.startsWith('GITHUB_') || k.startsWith('FORGE_')) delete env[k];
  const r = spawnSync(process.execPath, [MIGRATION_ORDER], {
    cwd: tree,
    encoding: 'utf8',
    env: { ...env, GITHUB_BASE_REF: 'dev' },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('Next free clears what local trees hold unpushed (debt 2b1fc2bb)', () => {
  it('names a number above the local branch and the worktree, not the next after origin', () => {
    const r = migrationOrder();
    expect(r.out).toContain(`Next free: when ${T0 + 7 * DAY}, index 3.`);
    expect(r.out).toMatch(/clears 2 local branch\(es\) or worktree\(s\)/);
    expect(r.out).toContain('held');
    expect(r.out).toContain(parked);
  });

  it('keeps the verdict the open set gives: a local tree on our index refuses nothing', () => {
    const r = migrationOrder();
    expect(r.out).toMatch(/^migration-order: 1 migration\(s\) landing, 0 open branch\(es\) read/m);
    expect(r.out).not.toMatch(/refusal/);
    expect(r.status).toBe(0);
  });

  it('names a worktree whose journal will not read as not counted, and still passes', () => {
    broken = join(dir, 'broken');
    git(tree, 'worktree', 'add', '-q', '--detach', broken, 'origin/dev');
    writeFileSync(join(broken, JOURNAL), '{ not json');
    const r = migrationOrder();
    expect(r.out).toContain(`Not counted, their journal would not read: ${broken}`);
    expect(r.status).toBe(0);
  });
});
